import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * GANMA!, as the extension of Keiyoushi reads it (src/ja/ganma of keiyoushi/extensions-source, 2026-12): the persisted
 * queries of /api/graphql, the old /api/1.x endpoints are gone. A manga is a magazine (its id or its alias, the API takes
 * either), a chapter a story. Stories that are not for the web only are read with the User-Agent of the app.
 */

const HASH = {
    magazineDetail: '9a1460a42f8d04c70b23bb9ad763d0dbef2eb6f5d05dafca98ca2be8a2bfe867',
    storyInfoList: 'acd460c52a231029d09e1ccca0aa06b99ae8163d5edff661cd64984ebb6dc4c3',
    magazineStoryForReader: '44e35d8af09515a315b06090723b72753828cf799466e3e1d722786844676617',
    finishedMagazines: 'ade49c46df5ef36f15485df70f656fb14f3261e90863fcd9ffbcc10baf30bc4c',
    serialMagazinesByDayOfWeek: 'f1778757c51a4f8b59d91032096dd11b2071cb4191ca1904744672c814d16a97',
};

const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

const READER_USER_AGENT = 'GanmaReader/10.11.0 Android';

export default class Ganma extends Connector {
    constructor() {
        super();
        super.id = 'ganma';
        super.label = 'GANMA!';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://ganma.jp';
        this.requestOptions.headers.set('x-from', this.url + '/web');
    }

    async _graphQL(operationName, variables, userAgent) {
        const request = new Request(new URL('/api/graphql', this.url), {
            ...this.requestOptions,
            method: 'POST',
            headers: new Headers(this.requestOptions.headers),
            body: JSON.stringify({
                operationName,
                variables,
                extensions: { persistedQuery: { version: 1, sha256Hash: HASH[operationName] } },
            }),
        });
        request.headers.set('content-type', 'application/json');
        request.headers.set('accept', 'application/json');
        if (userAgent) {
            request.headers.set('x-user-agent', userAgent);
        }
        const answer = await this.fetchJSON(request);
        if (!answer.data) {
            const errors = (answer.errors || []).map((error) => error.message).join('\n');
            throw new Error(`${this.label}: ${errors || 'No data available!'}`);
        }
        return answer.data;
    }

    _mangaOf(magazine) {
        return {
            id: magazine.magazineId || magazine.alias,
            title: magazine.title.trim(),
        };
    }

    async _getMangaFromURI(uri) {
        const alias = uri.pathname.split('/').filter(Boolean).pop();
        const { magazine } = await this._graphQL('magazineDetail', { magazineIdOrAlias: alias });
        const manga = this._mangaOf({ alias, ...magazine });
        return new Manga(this, manga.id, manga.title);
    }

    // the serials of each day of the week and the finished magazines
    async _getMangas() {
        const magazines = [];
        for (const dayOfWeek of DAYS) {
            for (let after = null, run = true; run;) {
                const {
                    serialPerDayOfWeek: { panels },
                } = await this._graphQL('serialMagazinesByDayOfWeek', { dayOfWeek, after });
                magazines.push(...panels.edges.map((edge) => edge.node.storyInfo.magazine));
                run = panels.pageInfo.hasNextPage && !!panels.pageInfo.endCursor;
                after = panels.pageInfo.endCursor;
            }
        }
        for (let after = null, run = true; run;) {
            const {
                magazinesByCategory: { magazines: finished },
            } = await this._graphQL('finishedMagazines', { after });
            magazines.push(...finished.edges.map((edge) => edge.node));
            run = finished.pageInfo.hasNextPage && !!finished.pageInfo.endCursor;
            after = finished.pageInfo.endCursor;
        }
        const seen = new Set();
        return magazines
            .map((magazine) => this._mangaOf(magazine))
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const chapters = [];
        for (let after = null, run = true; run;) {
            const {
                magazine: { storyInfos },
            } = await this._graphQL('storyInfoList', {
                magazineIdOrAlias: manga.id,
                first: 9999,
                after,
            });
            chapters.push(
                ...storyInfos.edges.map(({ node }) => ({
                    id: node.storyId,
                    title: [node.title, node.subtitle].filter(Boolean).join(' ').trim(),
                })),
            );
            const pageInfo = storyInfos.pageInfo;
            run = !!(pageInfo && pageInfo.hasNextPage && pageInfo.endCursor);
            after = pageInfo && pageInfo.endCursor;
        }
        // the oldest comes first
        return chapters.reverse();
    }

    async _getPages(chapter) {
        const variables = { magazineIdOrAlias: chapter.manga.id, storyId: chapter.id };
        // a story for the web only is read like a browser, the others like the app
        let { storyContents } = (await this._graphQL('magazineStoryForReader', variables)).magazine;
        if (storyContents.error || !storyContents.pageImages) {
            storyContents = (
                await this._graphQL('magazineStoryForReader', variables, READER_USER_AGENT)
            ).magazine.storyContents;
        }
        if (storyContents.error || !storyContents.pageImages) {
            throw new Error(`The chapter '${chapter.title}' is neither public, nor purchased!`);
        }
        const { pageCount, pageImageBaseURL, pageImageSign } = storyContents.pageImages;
        const pages = Array.from({ length: pageCount }, (_, index) => {
            const uri = new URL(`${pageImageBaseURL}${index + 1}.jpg?${pageImageSign}`);
            uri.searchParams.set('w', '4999');
            return uri.href;
        });
        if (storyContents.afterword && storyContents.afterword.imageURL) {
            const uri = new URL(storyContents.afterword.imageURL);
            uri.searchParams.set('w', '4999');
            pages.push(uri.href);
        }
        return pages;
    }
}

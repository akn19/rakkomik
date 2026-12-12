import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/**
 * Comick (comick.live, mirror comick.art) is the copy of the closed comick.io: the comics are addressed by their slug
 * (`/comic/<slug>`), the data of a page is embedded as JSON (`#comic-data`, `#sv-data`) and the chapters come from the
 * API of the website itself (`/api/comics/<slug>/chapter-list`).
 */
export default class ComicK extends Connector {
    constructor() {
        super();
        super.id = 'comick';
        super.label = 'ComicK';
        this.tags = ['manga', 'english'];
        this.url = 'https://comick.live';
        this.requestOptions.headers.set('x-origin', this.url);
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        return /^https?:\/\/(www\.)?comick\.(live|art)$/.test(uri.origin);
    }

    // the JSON that the website embeds into its pages in a script element
    async _getEmbeddedJSON(uri, id) {
        const request = new Request(uri, this.requestOptions);
        const [script] = await this.fetchDOM(request, 'script#' + id);
        if (!script) {
            throw new Error(`The page "${uri}" holds no data (#${id})!`);
        }
        return JSON.parse(script.text);
    }

    // the API answers 429 when it is asked too fast: it is asked again after a short pause, as the extension does
    async _fetchAPI(path) {
        const uri = new URL(path, this.url);
        const request = new Request(uri, this.requestOptions);
        request.headers.set('accept', 'application/json, text/plain, */*');
        for (let attempt = 0; ; attempt++) {
            try {
                return await this.fetchJSON(request);
            } catch (error) {
                if (attempt >= 10 || !/status: 429/.test(error.message)) {
                    throw error;
                }
                await this.wait(500);
            }
        }
    }

    async _getMangaFromURI(uri) {
        const data = await this._getEmbeddedJSON(new URL(uri.pathname, this.url), 'comic-data');
        return new Manga(this, data.slug, data.title.trim());
    }

    async _getMangas() {
        // the website only has a search that pages through a cursor, at two requests a second: far too slow for its catalog
        throw new Error(
            'This website provides a manga list that is to large to scrape, please copy and paste the URL containing the chapters directly from your browser into HakuNeko.',
        );
    }

    async _getChapters(manga) {
        const path = `/api/comics/${encodeURIComponent(manga.id)}/chapter-list`;
        const first = await this._fetchAPI(path);
        const rest = await inParallel(
            pagesFrom(2, (first.pagination && first.pagination.last_page) || 1),
            (page) => this._fetchAPI(path + '?page=' + page),
            { concurrency: 2, perSecond: 2, wait: this.wait.bind(this) },
        );
        return [first, ...rest]
            .flatMap((answer) => answer.data || [])
            .map((item) => {
                let title = '';
                if (item.vol) {
                    title += `Vol. ${item.vol} `;
                }
                title += `Ch. ${item.chap}`;
                if (item.title) {
                    title += ` - ${item.title}`;
                }
                title += ` (${item.lang})`;
                if (item.group_name && item.group_name.length) {
                    title += ` [${item.group_name.join(', ')}]`;
                }
                return {
                    id: `/comic/${manga.id}/${item.hid}-chapter-${item.chap}-${item.lang}`,
                    title: title,
                    language: item.lang,
                };
            });
    }

    async _getPages(chapter) {
        const data = await this._getEmbeddedJSON(new URL(chapter.id, this.url), 'sv-data');
        return data.chapter.images.map((image) => image.url);
    }
}

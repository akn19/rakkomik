import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * Ikiru (v2.ikiru.wtf) answers through its API since its new website, as the Ikiru extension of Keiyoushi reads it (src/id/ikiru
 * of keiyoushi/extensions-source, 2026-12): the series from `/api/v1/series`, a series with its chapters from
 * `/api/v1/series/<slug>`, the pages of a chapter from `/api/v1/series/<slug>/chapters/<number>`. The ids keep the paths of
 * the former website (`/manga/<slug>/`, `/manga/<slug>/chapter-<number>`), so stored lists and chapters stay matched. The
 * website changes its domain, so the address is a setting.
 */

// the most that the API hands out at once
const SERIES_PER_PAGE = 50;

export default class Ikiru extends Connector {
    constructor() {
        super();
        super.id = 'ikiru';
        super.label = 'Ikiru';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = { url: 'https://ikiru.id/', domains: /^https:\/\/v\d+\.ikiru\.[a-z]+$/ };
        this.tags = ['manga', 'manhwa', 'manhua', 'indonesian'];
        this.config = {
            url: {
                label: 'URL',
                description: `This website changes its domain regularly.\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: 'https://v2.ikiru.wtf',
            },
        };
    }

    get url() {
        // an origin, without a slash at the end: canHandleURI compares it with the origin of a link
        return this.config.url.value.trim().replace(/\/+$/, '');
    }

    set url(value) {
        if (this.config && value) {
            this.config.url.value = value;
            Engine.Settings.save();
        }
    }

    canHandleURI(uri) {
        // the links of the earlier numbered domains as well
        return uri.origin === this.url || /^https?:\/\/(?:[\w-]+\.)?ikiru\.wtf$/.test(uri.origin);
    }

    /**
     * The data of an answer of the API, which says that it failed with the status 200 as well.
     */
    async _api(path, params = []) {
        const uri = new URL('/api/v1' + path, this.url);
        params.forEach(([name, value]) => uri.searchParams.set(name, value));
        const answer = await this.fetchJSON(new Request(uri, this.requestOptions), 2);
        if (!answer || !answer.success || answer.data == null) {
            throw new Error(
                `${this.label} refused "${uri.pathname}": ${(answer && answer.message) || 'no data'}`,
            );
        }
        return answer;
    }

    // the slug of a series in a path of the former website (/manga/<slug>/) or of the new one (/series/<slug>)
    _slugOf(path) {
        return path.split('/').filter(Boolean)[1];
    }

    async _getMangaFromURI(uri) {
        const slug = this._slugOf(uri.pathname);
        const { data } = await this._api('/series/' + encodeURIComponent(slug));
        return new Manga(this, `/manga/${data.slug}/`, data.title.trim());
    }

    async _getMangas() {
        const page = (number) =>
            this._api('/series', [
                ['page', number],
                ['limit', SERIES_PER_PAGE],
            ]);
        const first = await page(1);
        const rest = await inParallel(
            pagesFrom(2, (first.pagination && first.pagination.totalPages) || 1),
            page,
            { concurrency: 3, perSecond: 4 },
        );
        return [first, ...rest].flatMap(({ data }) =>
            data.map((series) => ({ id: `/manga/${series.slug}/`, title: series.title.trim() })),
        );
    }

    async _getChapters(manga) {
        const slug = this._slugOf(manga.id);
        const { data } = await this._api('/series/' + encodeURIComponent(slug));
        return data.chapters.map(({ chapterNumber, title }) => {
            const number = String(chapterNumber);
            // the website repeats the series in the title: "<slug> Chapter 0" is "Chapter 0"
            const named = (title || '').match(/Chapter\s*[\d.]+(?:\s*[:-].*)?/gi);
            return {
                id: `/manga/${slug}/chapter-${number}`,
                title: named
                    ? named
                          .pop()
                          .replace(/^chapter/i, 'Chapter')
                          .trim()
                    : `Chapter ${number}`,
            };
        });
    }

    async _getPages(chapter) {
        const [, slug, number] = chapter.id.match(/\/manga\/([^/]+)\/chapter-([\d.]+)\/?$/) || [];
        if (!slug) {
            throw new Error(
                `Refresh the chapter list of ${this.label}: "${chapter.id}" is a chapter of its former website!`,
            );
        }
        const { data } = await this._api(
            `/series/${encodeURIComponent(slug)}/chapters/${encodeURIComponent(number)}`,
        );
        return data.pages
            .slice()
            .sort((one, other) => one.pageNumber - other.pageNumber)
            .map((page) => page.imageUrl);
    }
}

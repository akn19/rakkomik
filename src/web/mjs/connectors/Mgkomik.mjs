import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
// the newest pages that an update of the list reads before it takes the whole list
const RECENT_PAGES = 20;
// the units of the dates that the list gives (in English, or in Indonesian)
const UNITS = {
    second: 1000,
    detik: 1000,
    minute: MINUTE,
    menit: MINUTE,
    hour: 60 * MINUTE,
    jam: 60 * MINUTE,
    day: DAY,
    hari: DAY,
    week: 7 * DAY,
    minggu: 7 * DAY,
    month: 30 * DAY,
    bulan: 30 * DAY,
    year: 365 * DAY,
    tahun: 365 * DAY,
};

/**
 * The time of a date of the list, which the site gives as the time since then ("2 years ago", "3 hari lalu"), or as a date.
 * @param {string} text
 * @param {number} [now]
 * @returns {number|undefined} milliseconds, as precise as the text
 */
export function timeOfDate(text, now = Date.now()) {
    const words = (text || '').trim().toLowerCase();
    if (/^(just now|baru saja)$/.test(words)) {
        return now;
    }
    if (/^(yesterday|kemarin)$/.test(words)) {
        return now - DAY;
    }
    const since = /^(\d+|an?|se)\s*([a-z]+?)s?\s+(ago|lalu|yang lalu)$/.exec(words);
    if (since && UNITS[since[2]]) {
        const count = /^\d+$/.test(since[1]) ? Number(since[1]) : 1;
        return now - count * UNITS[since[2]];
    }
    return Date.parse(words) || undefined;
}

export default class Mgkomik extends Connector {
    constructor() {
        super();
        super.id = 'mgkomik';
        super.label = 'MGKOMIK';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = {
            url: 'https://mgkomik.my.id/',
            domains: /^https:\/\/(?!komentar\.)[\w-]+\.mgkomik\.cc$/,
        };
        this.tags = ['webtoon', 'indonesian'];
        this.url = 'https://web1.mgkomik.cc';

        this.queryMangas = 'a.manga-title';
        this.queryChapters = '#chapterList a.chapter-link';
        // the pages are the images of the reader: fetchDOM turns every `img` into a `source` (Connector.createDOM)
        this.queryPages = '#readingContent source';
        this.queryTitleForURI = 'meta[property="og:title"], h1#mangaTitle, h1.manga-title';

        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        return uri.hostname === new URL(this.url).hostname && uri.pathname.startsWith('/komik/');
    }

    _createMangaRequest(page, order = 'alphabet') {
        let uri = new URL('/komik/', this.url);
        uri.searchParams.set('filter', '');
        uri.searchParams.set('order_by', order);
        uri.searchParams.set('page', page);
        return new Request(uri, this.requestOptions);
    }

    _assertReadablePage(dom, requestURL) {
        let title = dom.querySelector('title');
        title = title ? title.textContent : '';
        if (
            /just a moment|attention required|cloudflare/i.test(title) ||
            dom.querySelector('form#challenge-form')
        ) {
            throw new Error('Cloudflare challenge was returned for ' + requestURL);
        }
    }

    _getMangaID(uri) {
        let match = uri.pathname.match(/^\/komik\/[^/]+\/?/);
        if (!match) {
            throw new Error('Invalid MGKOMIK manga URL: ' + uri.href);
        }
        return match[0].endsWith('/') ? match[0] : match[0] + '/';
    }

    _getCleanTitle(title) {
        return title
            .replace(/\s+/g, ' ')
            .replace(/\s*-\s*MGKOMIK\s*$/i, '')
            .trim();
    }

    _getTotalPages(dom) {
        let scripts = [...dom.querySelectorAll('script')]
            .map((script) => script.textContent)
            .join('\n');
        let match = scripts.match(/totalPages\s*=\s*(\d+)/);
        if (match) {
            return Number(match[1]);
        }

        let pages = [...dom.querySelectorAll('.pagination a[href*="page="]')].map((link) => {
            return Number(new URL(this.getAbsolutePath(link, this.url)).searchParams.get('page'));
        });
        return Math.max(...pages.filter((page) => page), 1);
    }

    async _getMangaFromURI(uri) {
        let id = this._getMangaID(uri);
        let request = new Request(new URL(id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, this.queryTitleForURI);
        let element = [...data].shift();
        let title = element
            ? this._getCleanTitle(element.content || element.textContent)
            : id
                  .split('/')
                  .filter((part) => part)
                  .pop();
        return new Manga(this, id, title);
    }

    /**
     * The list: from the pages of the latest updates while the stored list has dates, up to a page whose comics were all
     * updated a day before the newest one of the stored list (the order of those pages is not exact, and the dates are
     * "3 hours ago"); the whole list (20 comics a page, some 300 pages, three at a time) when there is no stored list,
     * or too much changed since.
     */
    async _getMangas() {
        const stored = await Engine.Storage.loadMangaList(this.id).catch(() => undefined);
        const known = Array.isArray(stored) ? stored : [];
        const newest = known.reduce((max, manga) => Math.max(max, manga.updated || 0), 0);
        if (newest > 0) {
            const recent = await this._recentMangas(newest - DAY);
            if (recent) {
                const mangas = new Map(known.map((manga) => [manga.id, manga]));
                for (const manga of recent) {
                    mangas.set(manga.id, manga);
                }
                return [...mangas.values()];
            }
        }
        const first = await this._getMangasPage(1);
        const rest = await inParallel(
            pagesFrom(2, first.totalPages),
            async (page) => (await this._getMangasPage(page)).mangas,
            { concurrency: 3, perSecond: 3, wait: this.wait.bind(this) },
        );
        return [first.mangas, ...rest].flat();
    }

    async _recentMangas(since) {
        const mangas = [];
        for (let page = 1; page <= RECENT_PAGES; page++) {
            if (page > 1) {
                await this.wait(350);
            }
            const data = await this._getMangasPage(page, 'latest');
            mangas.push(...data.mangas);
            const reached =
                data.mangas.length === 0 ||
                data.mangas.every((manga) => (manga.updated || 0) < since);
            if (reached || page >= data.totalPages) {
                return mangas;
            }
        }
        return null;
    }

    async _getMangasPage(page, order) {
        let request = this._createMangaRequest(page, order);
        let dom = (await this.fetchDOM(request, 'body'))[0];
        this._assertReadablePage(dom, request.url);
        let mangas = [...dom.querySelectorAll(this.queryMangas)].map((element) => {
            // the card names its last chapters, the newest first, with the time since they came
            const card = element.closest('.manga-card');
            const date = card && card.querySelector('.chapter-date');
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: this._getCleanTitle(element.textContent),
                // the order of the list by the last update
                updated: date ? timeOfDate(date.textContent) : undefined,
            };
        });
        return {
            mangas,
            totalPages: this._getTotalPages(dom),
        };
    }

    async _getMangasFromPage(page) {
        return (await this._getMangasPage(page)).mangas;
    }

    async _getChapters(manga) {
        let request = new Request(new URL(manga.id, this.url), this.requestOptions);
        let dom = (await this.fetchDOM(request, 'body'))[0];
        this._assertReadablePage(dom, request.url);
        let data = [...dom.querySelectorAll(this.queryChapters)];
        if (!data.length) {
            throw new Error('No chapters found for ' + manga.title);
        }

        return data.map((element) => {
            let title = element.querySelector('.chapter-number') || element;
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: this._getCleanTitle(title.textContent),
                language: '',
            };
        });
    }

    async _getPages(chapter) {
        let request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        let dom = (await this.fetchDOM(request, 'body'))[0];
        this._assertReadablePage(dom, request.url);
        let pages = [...dom.querySelectorAll(this.queryPages)]
            .map((element) => {
                let link =
                    element.dataset['src'] ||
                    element.dataset['url'] ||
                    element.getAttribute('src') ||
                    element.getAttribute('srcset');
                if (!link) {
                    return undefined;
                }
                link = link.split(',').shift().trim().split(/\s+/).shift();
                return this.createConnectorURI({
                    url: this.getAbsolutePath(link, request.url),
                    referer: request.url,
                });
            })
            .filter((page) => page);

        if (!pages.length) {
            throw new Error('No pages found for ' + chapter.title);
        }
        return pages;
    }

    async _handleConnectorURI(payload) {
        let request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', payload.referer || this.url + '/');
        let response = await fetch(request);
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

const DAY = 24 * 60 * 60 * 1000;
// the newest pages that an update of the list reads before it takes the whole list
const RECENT_PAGES = 20;

/*
 * MGKOMIK (one.mgkomik.to since 2026-12; web1.mgkomik.cc and v1.mgkomik.cc lead there) was rebuilt: the list comes from
 * /api/browse, which answers JSON with the cards of a page as HTML, the chapters from #chList of the page of a comic, and
 * the pages from #rdPages of a chapter (the banners of advertisement are in .ad-slot around it). Dates are exact, in
 * `<time datetime>`. The addresses of the comics and chapters are the ones of the former website (/komik/<slug>/).
 */
export default class Mgkomik extends Connector {
    constructor() {
        super();
        super.id = 'mgkomik';
        super.label = 'MGKOMIK';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = {
            url: 'https://mgkomik.my.id/',
            domains: /^https:\/\/(?!komentar\.)[\w-]+\.mgkomik\.(?:cc|to)$/,
        };
        this.tags = ['webtoon', 'indonesian'];
        this.url = 'https://one.mgkomik.to';

        this.queryMangas = 'article.card';
        this.queryChapters = '#chList li > a';
        // the pages are the images of the reader: fetchDOM turns every `img` into a `source` (Connector.createDOM)
        this.queryPages = '#rdPages .rd-page source';
        this.queryTitleForURI = 'h1.d-title, meta[property="og:title"]';

        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        // the links of the former domains (web1.mgkomik.cc, id.mgkomik.cc, ...) as well
        return (
            (uri.origin === this.url || this.hub.domains.test(uri.origin)) &&
            uri.pathname.startsWith('/komik/')
        );
    }

    _createMangaRequest(page, order = 'alphabet') {
        const uri = new URL('/api/browse', this.url);
        uri.searchParams.set('order', order);
        uri.searchParams.set('page', page);
        const request = new Request(uri, this.requestOptions);
        request.headers.set('accept', 'application/json');
        request.headers.set('x-requested-with', 'XMLHttpRequest');
        return request;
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
            .replace(/\s+Bahasa Indonesia$/i, '')
            .trim();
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
     * updated a day before the newest one of the stored list (a margin: comics move while the pages are read); the whole
     * list (24 comics a page, some 250 pages, three at a time) when there is no stored list, or too much changed since.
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
        const request = this._createMangaRequest(page, order);
        const { html, pages } = await this.fetchJSON(request, 2);
        const mangas = [...this.createDOM(html).querySelectorAll(this.queryMangas)].flatMap(
            (card) => {
                const link = card.querySelector('.card-title a');
                if (!link) {
                    return [];
                }
                // the card names its last chapters, the newest first
                const date = card.querySelector('time[datetime]');
                return {
                    id: this.getRootRelativeOrAbsoluteLink(link, request.url),
                    title: this._getCleanTitle(link.textContent),
                    // the order of the list by the last update
                    updated: (date && Date.parse(date.getAttribute('datetime'))) || undefined,
                };
            },
        );
        return { mangas, totalPages: pages || 1 };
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
            let title = element.querySelector('.ch-name') || element;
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

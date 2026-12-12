import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';

/**
 * The text of an element without the text of its children (a title next to a badge in the same heading).
 * @param {Element} element
 * @returns {string}
 */
function ownText(element) {
    return [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join('')
        .trim();
}

/*
 * Toomics: the websites of Toomics, one per language (global.toomics.com/<language>, as the extension of Keiyoushi,
 * all/toomics, reads them). A connector sets `this.url` (the website of its language) and `this.path` (the lists of the
 * website). Only the free chapters can be read without an account.
 */
export default class Toomics extends Connector {
    constructor() {
        super();
        super.id = 'toomics';
        super.label = 'Toomics';
        this.tags = [];
        this.url = '';
        this.baseURL = 'https://global.toomics.com';

        // the lists of the website: the ranking and the new series (a string or a list of them)
        this.path = '/';
        this.queryMangaHeading = '#glo_contents section.relative h2';
        // the images of the website are <source> here (see Connector.createDOM)
        this.queryMangas = 'li > div.visual a:has(source)';
        this.queryMangaTitle = 'h4[class$="title"]';
        // the free chapters (coin-type1) and the ones already read (coin-type6)
        this.queryChapters = 'li.normal_ep:has(.coin-type1, .coin-type6)';
        this.queryChapterNumber = 'div.cell-num';
        this.queryChapterTitle = 'div.cell-title strong';
        this.queryChapterFilterInclude = undefined;
        this.queryChapterFilterExclude = undefined;
        this.queryPages = 'div[id^="load_image_"] source';
        // added to the address of a series: '/search/Y' skips the age check, which would lead to the first chapter
        // instead of the list
        this.mangaPathSuffix = '/search/Y';
    }

    get icon() {
        return '/img/connectors/toomics';
    }

    canHandleURI(uri) {
        // the websites of the languages share the domain: the language is the first folder of the address
        const site = new URL(this.url);
        const prefix = site.pathname.replace(/\/+$/, '');
        return (
            uri.origin === site.origin &&
            (prefix === '' || uri.pathname === prefix || uri.pathname.startsWith(prefix + '/'))
        );
    }

    async _initializeConnector() {
        // the age check is answered when a chapter asks for it (see _getPages), no window is needed
    }

    /**
     * A request with the website of the language as Referer, as the pages of the website ask.
     * @param {string|URL} url
     * @param {RequestInit} [init]
     * @returns {Request}
     */
    _request(url, init) {
        const request = new Request(new URL(url, this.baseURL), {
            ...this.requestOptions,
            ...init,
        });
        request.headers.set('x-referer', this.url);
        return request;
    }

    async _getMangaFromURI(uri) {
        const data = await this.fetchDOM(this._request(uri), this.queryMangaHeading);
        const path = uri.pathname + uri.search;
        const id = (path.match(/.+\/toon\/\d+/) || [path])[0];
        return new Manga(this, id, ownText(data[0]) || data[0].textContent.trim());
    }

    async _getMangas() {
        const mangas = new Map();
        for (const path of [].concat(this.path)) {
            const data = await this.fetchDOM(this._request(path), this.queryMangas);
            for (const element of data) {
                const link = this.getRootRelativeOrAbsoluteLink(element, this.baseURL).match(
                    /.+\/toon\/\d+/,
                );
                const heading = element.querySelector(this.queryMangaTitle);
                if (link && heading && !mangas.has(link[0])) {
                    mangas.set(link[0], {
                        id: link[0],
                        title: ownText(heading) || heading.textContent.trim(),
                    });
                }
            }
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        const path = /\/toon\/\d+$/.test(manga.id) ? manga.id + this.mangaPathSuffix : manga.id;
        const data = await this.fetchDOM(this._request(path), this.queryChapters);
        return data
            .filter(
                (element) =>
                    (!this.queryChapterFilterInclude ||
                        element.querySelector(this.queryChapterFilterInclude)) &&
                    !(
                        this.queryChapterFilterExclude &&
                        element.querySelector(this.queryChapterFilterExclude)
                    ),
            )
            .map((element) => {
                const link = element.matches('a') ? element : element.querySelector('a');
                const action = link && link.getAttribute('onclick');
                let href = link && link.getAttribute('href');
                if (action) {
                    const match =
                        action.match(/href='([^']+)'/) ||
                        action.match(/popup\s*\(\s*'[^']+'\s*,\s*'[^']*'\s*,\s*'([^']+)'/);
                    href = match ? match[1] : href;
                }
                if (!href || href.startsWith('javascript')) {
                    return undefined;
                }
                const number = element.querySelector(this.queryChapterNumber);
                const heading = this.queryChapterTitle
                    ? element.querySelector(this.queryChapterTitle)
                    : null;
                const num = number ? number.textContent.trim() : '';
                const title = heading ? ownText(heading) : '';
                return {
                    id: this.getRootRelativeOrAbsoluteLink(href, this.baseURL),
                    title: title ? [num, title].filter(Boolean).join(' - ') : 'Chapter: ' + num,
                };
            })
            .filter(Boolean);
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.baseURL);
        let dom = await this.fetchDOM(this._request(uri));
        if (dom.querySelector('div.section_age_verif')) {
            // the request of the button "I am over 18" of the website: the session shows the chapters for adults
            const language = new URL(this.url).pathname.replace(/\/+$/, '');
            const display = new URL(language + '/index/set_display/', this.baseURL);
            display.searchParams.set('display', 'A');
            display.searchParams.set('return', language || '/');
            await fetch(this._request(display));
            dom = await this.fetchDOM(this._request(uri));
            if (dom.querySelector('div.section_age_verif')) {
                throw new Error(
                    `${this.label} asks to confirm the age: open the website in the browser of the application once.`,
                );
            }
        }
        const meta = dom.querySelector('head meta[property="og:url"]');
        const referer = (meta && meta.getAttribute('content')) || uri.href;
        return [...dom.querySelectorAll(this.queryPages)].map((element) => {
            const src =
                element.dataset['src'] ||
                element.dataset['original'] ||
                element.getAttribute('src');
            return this.createConnectorURI({
                url: this.getAbsolutePath(src, this.baseURL),
                referer,
            });
        });
    }

    async _handleConnectorURI(payload) {
        // the images are asked for with the page of the chapter as Referer, as the reader of the website does
        const { url, referer } =
            typeof payload === 'string'
                ? { url: payload, referer: new URL(payload).origin }
                : payload;
        const request = new Request(url, this.requestOptions);
        request.headers.set('x-referer', referer);
        const response = await fetch(request);
        const data = await this._blobToBuffer(await response.blob());
        this._applyRealMime(data);
        return data;
    }
}

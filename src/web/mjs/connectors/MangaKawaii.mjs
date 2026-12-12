import MangaReaderCMS from './templates/MangaReaderCMS.mjs';
import Manga from '../engine/Manga.mjs';

// The website left the theme (read as the extension of Keiyoushi reads it today): it is in French only
export default class MangaKawaii extends MangaReaderCMS {
    constructor() {
        super();
        super.id = 'mangakawaii';
        super.label = 'MangaKawaii';
        this.tags = ['manga', 'french'];
        this.url = 'https://www.mangakawaii.fr';
        this.language = 'fr';

        this.requestOptions.headers.set('x-referer', this.url);
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'h1');
        return new Manga(this, uri.pathname, data[0].textContent.trim());
    }

    async _getMangas() {
        const mangas = [];
        const seen = new Set();
        for (let page = 1, run = true; run; page++) {
            const uri = new URL(`/mangas?page=${page}`, this.url);
            const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
            const added = [...body.querySelectorAll('a.mk-card[href*="/manga/"]')]
                .map((card) => {
                    const title = card.querySelector('p.mk-display');
                    const cover = card.querySelector('source[alt]');
                    return {
                        id: this.getRootRelativeOrAbsoluteLink(card, this.url),
                        title: (title
                            ? title.textContent
                            : cover
                              ? cover.getAttribute('alt')
                              : ''
                        ).trim(),
                    };
                })
                .filter((manga) => manga.title && !seen.has(manga.id) && seen.add(manga.id));
            mangas.push(...added);
            // the pagination links to the next page while there is one
            run =
                added.length > 0 &&
                [...body.querySelectorAll('nav[aria-label="Pagination"] a[href]')].some((anchor) =>
                    new RegExp(`[?&]page=${page + 1}(?:[&#]|$)`).test(anchor.getAttribute('href')),
                );
        }
        return mangas;
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        // the page of the manga shows the first chapters, the list of the chapters has them all (page by page)
        const list = body.querySelector('[data-url*="chapitres"]');
        const base = new URL(
            list ? list.getAttribute('data-url') : uri.pathname.replace(/\/*$/, '/chapitres'),
            this.url,
        );
        const chapters = this._getChaptersFromRows(body);
        const seen = new Set(chapters.map((chapter) => chapter.id));
        for (let page = chapters.length > 0 ? 2 : 1, run = true; run; page++) {
            const link = new URL(base);
            link.searchParams.set('page', page);
            const [rows] = await this.fetchDOM(new Request(link, this.requestOptions), 'body');
            const added = this._getChaptersFromRows(rows).filter(
                (chapter) => !seen.has(chapter.id) && seen.add(chapter.id),
            );
            chapters.push(...added);
            run = added.length > 0;
        }
        return chapters;
    }

    _getChaptersFromRows(body) {
        return [...body.querySelectorAll('div.ch-row a.ch-num')].map((anchor) => ({
            id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
            title: anchor.textContent.trim(),
            language: this.language,
        }));
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        // the reader holds the images in its Alpine state: `x-data="...JSON.parse('{"imgs":[...]}')..."`
        const reader = body.querySelector('[x-data*="imgs"]');
        let state = reader ? reader.getAttribute('x-data') : '';
        for (let previous = null; state !== previous;) {
            previous = state;
            state = state
                .replace(/\\\\/g, '\\')
                .replace(/\\u0022/g, '"')
                .replace(/\\u0026/g, '&')
                .replace(/\\\//g, '/');
        }
        const images = state.match(/"imgs":\s*\[([\s\S]*?)]/);
        let links = [];
        try {
            links = images ? JSON.parse(`[${images[1]}]`) : [];
        } catch {
            links = [];
        }
        // the list also holds traps that are no images of the chapter
        links = [...new Set(links.filter((link) => !link.includes('__mk_trap__')))];
        if (links.length === 0) {
            links = [...body.querySelectorAll('source[id^="pg-"]')]
                .map((image) => image.getAttribute('src'))
                .filter(Boolean);
        }
        return links.map((link) =>
            this.createConnectorURI({ url: new URL(link, uri).href, referer: uri.href }),
        );
    }

    async _handleConnectorURI(payload) {
        let request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', payload.referer);
        let response = await fetch(request);
        let data = await response.blob();
        return this._blobToBuffer(data);
    }
}

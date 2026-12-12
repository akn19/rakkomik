import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * Desu as the extension of Keiyoushi reads it: the list from the catalog pages, the chapters and their pictures from
 * the API of the website (/api/manga/<id>/...). The address of a manga (/manga/<slug>.<id>/) ends with its id.
 */
const PAGE_COUNTER = /Страница\s+(\d+)\s+из\s+(\d+)/;

export default class Desu extends Connector {
    constructor() {
        super();
        super.id = 'desu';
        super.label = 'Desu';
        this.tags = ['manga', 'webtoon', 'russian'];
        this.url = 'https://desu.uno';
        this.requestOptions.headers.set('x-referer', this.url + '/');
        // the website lets a client through that says it is no browser, as the extension of Keiyoushi does
        this.requestOptions.headers.set('x-user-agent', 'RakKomik (Desu connector)');
        // the API ids of the chapters, by the address of the chapter (see _getPages)
        this.chapterIds = new Map();
    }

    // the catalog and the API need no page of the website in a window
    async _initializeConnector() {}

    _mangaNumber(id) {
        const match = id.match(/\.(\d+)\/?$/) || id.match(/^\/(\d+)\/?$/);
        if (!match) {
            throw new Error(`The manga "${id}" has no id of the website: update the manga list.`);
        }
        return match[1];
    }

    async _getMangaFromURI(uri) {
        // /manga/<slug>.<id>/ and the pages of its chapters below it
        const path = '/' + uri.pathname.split('/').filter(Boolean).slice(0, 2).join('/') + '/';
        const request = new Request(
            new URL('/api/manga/' + this._mangaNumber(path) + '/', this.url),
            this.requestOptions,
        );
        const { manga } = await this.fetchJSON(request, 3);
        return new Manga(this, path, (manga.name || manga.russian).trim());
    }

    async _getMangas() {
        const first = await this.fetchDOM(this._catalogPage(1));
        const header = first.querySelector('span.pageNavHeader');
        const counter = (header ? header.textContent : first.textContent).match(PAGE_COUNTER);
        const pageCount = counter ? parseInt(counter[2]) : 1;
        const rest = await inParallel(
            pagesFrom(2, pageCount),
            async (page) => this._mangasOf(await this.fetchDOM(this._catalogPage(page))),
            // the website answers a request every two seconds
            { concurrency: 1, perSecond: 0.5, wait: this.wait.bind(this) },
        );
        return [this._mangasOf(first), ...rest].flat();
    }

    _catalogPage(page) {
        const uri = new URL('/manga/', this.url);
        if (page > 1) {
            uri.searchParams.set('page', page);
        }
        // the order in which they were added stays the same while the pages are read
        uri.searchParams.set('order_by', 'id');
        return new Request(uri, this.requestOptions);
    }

    _mangasOf(dom) {
        return [...dom.querySelectorAll('ol.memberList > li.memberListItem')]
            .map((item) => item.querySelector('h3 a.animeTitle') || item.querySelector('h3 a'))
            .filter((link) => link && /\.\d+\/?$/.test(link.getAttribute('href').split('?')[0]))
            .map((link) => ({
                id: this.getRootRelativeOrAbsoluteLink(
                    link.getAttribute('href').split('?')[0],
                    this.url + '/',
                ),
                title: link.textContent.trim(),
            }));
    }

    async _getChapters(manga) {
        const number = this._mangaNumber(manga.id);
        const request = new Request(
            new URL(`/api/manga/${number}/chapters`, this.url),
            this.requestOptions,
        );
        const { chapters } = await this.fetchJSON(request, 3);
        return chapters.map((chapter) => {
            const id = this.getRootRelativeOrAbsoluteLink(chapter.view_url, this.url + '/');
            this.chapterIds.set(id, chapter.id);
            const title = `Том ${chapter.volume}. Глава ${chapter.number}`;
            return {
                id,
                title: chapter.title ? `${title} - ${chapter.title}` : title,
            };
        });
    }

    async _getPages(chapter) {
        if (!this.chapterIds.has(chapter.id)) {
            await this._getChapters(chapter.manga);
        }
        const chapterId = this.chapterIds.get(chapter.id);
        if (chapterId === undefined) {
            throw new Error(
                'The chapter is not in the list of the website any more: update the chapter list.',
            );
        }
        const number = this._mangaNumber(chapter.manga.id);
        const request = new Request(
            new URL(`/api/manga/${number}/chapters/${chapterId}`, this.url),
            this.requestOptions,
        );
        const data = await this.fetchJSON(request, 3);
        return data.chapter.pages.map((page) =>
            this.createConnectorURI(this.getAbsolutePath(page.url, this.url)),
        );
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload, this.requestOptions);
        const response = await fetch(request);
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }
}

import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';

// Reader: https://foolcode.github.io/FoOlSlide/ (read as the FoolSlide multisrc of Keiyoushi and HaruNeko read it)
export default class FoolSlide extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.url = undefined;

        // the directory of the reader, its pages are `{path}{page}/`
        this.path = '/directory/';

        this.queryMangas = 'div.group';
        // the link of a manga in its entry of the directory (the first one that has its title)
        this.queryMangaLink = 'div.title a, a[title]';
        this.queryMangasNextPage = 'div.next';
        this.queryMangaTitle = 'div.info h1.title, div.comic h1.title, h1.title';
        this.queryChapters = 'div.list div.element div.title a, div.group div.element div.title a';
        this.language = '';
    }

    /**
     * A request that answers the question of the reader whether adult content may be shown, as the reader asks it on
     * the page of a manga and of a chapter.
     */
    _adultRequest(uri) {
        const request = new Request(uri, {
            ...this.requestOptions,
            method: 'POST',
            body: 'adult=true',
            headers: new Headers(this.requestOptions.headers),
        });
        request.headers.set('content-type', 'application/x-www-form-urlencoded');
        request.headers.set('x-origin', new URL(this.url).origin);
        return request;
    }

    async _getMangas() {
        const mangas = new Map();
        for (let page = 1; ; page++) {
            const uri = new URL(this.path + page + '/', this.url);
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions), undefined, 5);
            const fresh = [...dom.querySelectorAll(this.queryMangas)]
                .map((group) => group.querySelector(this.queryMangaLink))
                .filter(Boolean)
                .map((element) => ({
                    id: this.getRelativeLink(element),
                    title: (element.text || element.title || '').trim(),
                }))
                .filter((manga) => manga.title && !mangas.has(manga.id));
            fresh.forEach((manga) => mangas.set(manga.id, manga));
            // the last page has no link to the next one; a page past it repeats one before it, or is empty
            if (fresh.length === 0 || !dom.querySelector(this.queryMangasNextPage)) {
                return [...mangas.values()];
            }
        }
    }

    async _getMangaFromURI(uri) {
        const [element] = await this.fetchDOM(this._adultRequest(uri), this.queryMangaTitle);
        return element
            ? new Manga(this, uri.pathname + uri.search, element.textContent.trim())
            : super._getMangaFromURI(uri);
    }

    async _getChapters(manga) {
        let uri = new URL(manga.id, this.url);
        let data = await this.fetchDOM(this._adultRequest(uri), this.queryChapters);
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.text.trim(),
                language: this.language,
            };
        });
    }

    async _getPages(chapter) {
        let request = this._adultRequest(new URL(chapter.id, this.url));
        let response = await fetch(request);
        let data = await response.text();
        let pages = undefined;
        let pagesRAW = data.match(/pages\s*=\s*(\[.*?\])\s*;/);
        if (pagesRAW instanceof Array) {
            pages = pagesRAW[1];
        }
        let pagesB64 = data.match(/pages\s*=\s*JSON.parse\s*\(\s*atob\s*\("(.*?)"\s*\)\s*\)\s*;/);
        if (pagesB64 instanceof Array) {
            pages = atob(pagesB64[1]);
        }
        if (!pages) {
            throw new Error(`Failed to extract page list!`);
        }
        return JSON.parse(pages).map((page) => this.getAbsolutePath(page.url, request.url));
    }
}

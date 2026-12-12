import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * LeerCapitulo, as the extension of Keiyoushi (es/leercapitulo) reads its current website: the list from the pages of
 * /manga/, the chapters from the page of a manga, and the images from the page of a chapter. Keiyoushi asks the website
 * for one page every three seconds, so does the list here.
 */
export default class LeerCapitulo extends Connector {
    constructor() {
        super();
        super.id = 'leercapitulo';
        super.label = 'LeerCapitulo';
        this.tags = ['manga', 'spanish'];
        this.url = 'https://www.leercapitulo.co';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        // the links of the earlier domain as well
        return /^https?:\/\/(?:www\.)?leercapitulo\.(?:co|com)$/.test(uri.origin);
    }

    async _getMangaFromURI(uri) {
        // the website leads an old slug to the current one
        const response = await fetch(
            new Request(new URL(uri.pathname, this.url), this.requestOptions),
        );
        const dom = this.createDOM(await response.text());
        const heading =
            dom.querySelector('h1') || dom.querySelector('ol.breadcrumb li:last-of-type');
        return new Manga(this, new URL(response.url).pathname, heading.textContent.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const uri = new URL('/manga/', this.url);
            uri.searchParams.set('page', page);
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions), undefined, 3);
            const mangas = [...dom.querySelectorAll('article.lc-card a.lc-card-name')].map(
                (element) => ({
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: element.textContent.trim(),
                }),
            );
            mangaList.push(...mangas);
            run = mangas.length > 0 && dom.querySelector('a.page-link[rel="next"]') !== null;
            if (run) {
                await this.wait(3000);
            }
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'a.lc-chapter-row');
        return data.map((element) => {
            const name = element.querySelector('.n');
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: (name || element).textContent.trim(),
            };
        });
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, '#lcPages source');
        // the images load lazily from data-src, a src next to it is a placeholder
        const lazy = data.filter((element) => element.dataset.src);
        return (
            lazy.length > 0
                ? lazy.map((element) => element.dataset.src)
                : data.map((element) => element.getAttribute('src'))
        )
            .filter(Boolean)
            .map((link) => this.getAbsolutePath(link, request.url));
    }
}

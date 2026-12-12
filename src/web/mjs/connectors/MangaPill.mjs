import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class MangaPill extends Connector {
    constructor() {
        super();
        super.id = 'mangapill';
        super.label = 'Mangapill';
        this.tags = ['manga', 'english'];
        this.url = 'https://mangapill.com';
        // the image CDN only answers requests that come from the website
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.container h1');
        return new Manga(this, uri.pathname, data[0].textContent.trim());
    }

    async _getMangas() {
        // a search without a query and without filters lists every manga of the website
        const mangaList = [];
        const seen = new Set();
        for (let page = 1; ; page++) {
            const { mangas, next } = await this._getMangasFromPage(page);
            const fresh = mangas.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
            mangaList.push(...fresh);
            if (!next || !fresh.length) {
                return mangaList;
            }
        }
    }

    async _getMangasFromPage(page) {
        const uri = new URL('/search', this.url);
        uri.searchParams.set('page', page);
        uri.searchParams.set('q', '');
        uri.searchParams.set('status', '');
        uri.searchParams.set('type', '');
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        const mangas = [...body.querySelectorAll('.grid > div:not([class])')]
            .map((element) => {
                const link = element.querySelector('a[href^="/manga/"]');
                const title = element.querySelector('div.line-clamp-2');
                return link && title
                    ? {
                          id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                          title: title.textContent.trim(),
                      }
                    : undefined;
            })
            .filter((manga) => manga);
        return { mangas, next: Boolean(body.querySelector('a.btn.btn-sm')) };
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, '#chapters > div > a');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.textContent.trim(),
            };
        });
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'picture source[data-src]');
        return data.map((element) =>
            this.createConnectorURI(this.getAbsolutePath(element.dataset.src, request.url)),
        );
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

export default class XlecX extends Connector {
    constructor() {
        super();
        super.id = 'xlecx';
        super.label = 'XlecX';
        this.tags = ['hentai', 'porn', 'english'];
        this.url = 'https://xlecx.one';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [title] = await this.fetchDOM(request, 'h1');
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    async _getMangas() {
        // the newest galleries first, the order the website lists them in
        const first = await this.fetchDOM(this._listPage(1));
        const mangaList = this._mangasOf(first);
        const last = Math.max(
            1,
            ...[...first.querySelectorAll('#pagination .pagination__pages a')]
                .map((element) => parseInt(element.textContent.trim()))
                .filter((page) => !isNaN(page)),
        );
        if (last > 1) {
            const pages = await inParallel(
                pagesFrom(2, last),
                async (page) => this._mangasOf(await this.fetchDOM(this._listPage(page))),
                { wait: this.wait.bind(this) },
            );
            pages.forEach((mangas) => mangaList.push(...mangas));
            return mangaList;
        }
        // no page numbers: follow the link to the next page
        for (let page = 2, dom = first; this._hasNextPage(dom); page++) {
            dom = await this.fetchDOM(this._listPage(page));
            const mangas = this._mangasOf(dom);
            if (mangas.length === 0) {
                break;
            }
            mangaList.push(...mangas);
        }
        return mangaList;
    }

    _listPage(page) {
        const path =
            page > 1 ? `/f/sort=date/order=desc/page/${page}/` : '/f/sort=date/order=desc/';
        return new Request(new URL(path, this.url), this.requestOptions);
    }

    _hasNextPage(dom) {
        return [...dom.querySelectorAll('#pagination > .pagination__pages > a')].some((element) =>
            element.textContent.includes('Next'),
        );
    }

    _mangasOf(dom) {
        return [...dom.querySelectorAll('#dle-content > a.thumb')].map((element) => {
            const image = element.querySelector('source');
            const heading = element.querySelector('h3.thumb__title');
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: (
                    (image && image.getAttribute('alt')) ||
                    (heading ? heading.textContent : '')
                ).trim(),
            };
        });
    }

    async _getChapters(manga) {
        return [Object.assign({ language: '' }, manga)];
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const dom = await this.fetchDOM(request);
        const images = (selector) =>
            [...dom.querySelectorAll(selector)]
                .map((element) => element.dataset.src || element.getAttribute('src'))
                .filter(Boolean)
                .map((link) => this.getAbsolutePath(link, request.url));
        // the full size images first, then images that link to their full size, then the thumbnails
        let pages = images('#content-2 > .imagegall23 > source');
        if (pages.length === 0) {
            pages = [...dom.querySelectorAll('.page__text a')]
                .filter((element) => element.querySelector('source'))
                .map((element) => this.getAbsolutePath(element.getAttribute('href'), request.url));
        }
        if (pages.length === 0) {
            pages = images('#content-1 > .imagegall23 > source');
        }
        if (pages.length === 0) {
            // the structured data of the page lists the images too (it may contain other pictures)
            const script = dom.querySelector('script[type="application/ld+json"]');
            const graph = script ? JSON.parse(script.textContent)['@graph'] : [];
            pages = graph && graph.length ? graph[0].image || [] : [];
        }
        return pages;
    }
}

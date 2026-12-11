import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * Komiku (komiku.org, formerly komiku.id), as the Komiku extension of Keiyoushi reads it (src/id/komiku of
 * keiyoushi/extensions-source, 2026-12): the chapters from `#Daftar_Chapter` of a manga, the pages from the images of
 * `#Baca_Komik` that have a `data-src` (the one without is the opening image of the website). The list of the website
 * (`/daftar-komik/?tipe=…&halaman=…`, 50 per page) is read type by type.
 */
export default class Komiku extends Connector {
    constructor() {
        super();
        super.id = 'komiku';
        super.label = 'Komiku';
        this.tags = ['manga', 'indonesian'];
        this.url = 'https://komiku.org';
        this.paths = ['manga', 'manhua', 'manhwa'];
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:www\.)?komiku\.(?:org|id)$/.test(uri.origin);
    }

    async _getMangaFromURI(uri) {
        const request = new Request(new URL(uri.pathname, this.url), this.requestOptions);
        const [title] = await this.fetchDOM(request, 'h1 span[itemprop="name"]');
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    // a page of the list of the website, and how many pages the list of the type has ("Halaman 1 dari 87")
    async _getListPage(type, page) {
        const uri = new URL('/daftar-komik/', this.url);
        uri.searchParams.set('tipe', type);
        uri.searchParams.set('halaman', page);
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        const pages = (body.textContent.match(/Halaman\s+\d+\s+dari\s+(\d+)/i) || [])[1];
        const mangas = [...body.querySelectorAll('article.manga-card h4 a')].map((element) => ({
            id: this.getRootRelativeOrAbsoluteLink(element, this.url),
            title: element.textContent.trim(),
        }));
        return { mangas, pages: parseInt(pages, 10) || 1 };
    }

    async _getMangas() {
        const mangaList = [];
        for (const type of this.paths) {
            const first = await this._getListPage(type, 1);
            const rest = await inParallel(
                pagesFrom(2, first.pages),
                (page) => this._getListPage(type, page),
                { concurrency: 2, perSecond: 2 },
            );
            mangaList.push(...[first, ...rest].flatMap(({ mangas }) => mangas));
        }
        // a manga of several types is listed once
        const seen = new Set();
        return mangaList.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'table#Daftar_Chapter td.judulseries a');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.text.replace(manga.title, '').trim(),
            };
        });
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const request = new Request(uri, this.requestOptions);
        // the images of a page are `source` elements for a connector (see Connector.createDOM)
        const data = await this.fetchDOM(request, '#Baca_Komik source[data-src]');
        return data.map((element) => this.getAbsolutePath(element.dataset.src, this.url));
    }
}

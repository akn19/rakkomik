import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/**
 * The website as the extension of Keiyoushi reads it: the genre "All" (/Genre/All/<page>) lists the series, the page of
 * a series its chapters, and the page of a chapter its images (img#gohere). The website moves between numbered
 * subdomains (ww1, ww2, ...), the current one is the one the address of the website leads to.
 */
export default class MangaFreak extends Connector {
    constructor() {
        super();
        super.id = 'mangafreak';
        super.label = 'MangaFreak';
        this.tags = ['manga', 'english'];
        this.url = 'https://ww3.mangafreak.me';
    }

    canHandleURI(uri) {
        return /https?:\/\/w+\d*.mangafreak.me/.test(uri.origin);
    }

    async _initializeConnector() {
        let uri = new URL(this.url);
        let request = new Request(uri.href, this.requestOptions);
        this.url = await Engine.Request.fetchUI(request, `window.location.origin`);
        console.log(`Assigned URL '${this.url}' to ${this.label}`);
    }

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(
            request,
            'div.manga_series_data h5, div.manga_series_data h1',
        );
        let id = uri.pathname;
        let title = data[0].textContent.trim();
        return new Manga(this, id, title);
    }

    async _getMangas() {
        const pages = [await this._getListPage(1)];
        // the link to the last page ends with its number; without it, up to the page that links no next one
        const last = pages[0].querySelector('a.last_p');
        const count = last && parseInt((last.getAttribute('href').match(/(\d+)\/?$/) || [])[1], 10);
        if (count) {
            pages.push(
                ...(await inParallel(pagesFrom(2, count), (page) => this._getListPage(page), {
                    concurrency: 3,
                    perSecond: 4,
                    wait: (ms) => this.wait(ms),
                })),
            );
        } else {
            while (pages[pages.length - 1].querySelector('a.next_p')) {
                pages.push(await this._getListPage(pages.length + 1));
            }
        }
        const mangas = new Map();
        pages
            .flatMap((page) => [...page.querySelectorAll('div.ranking_item a[href*="/Manga/" i]')])
            .filter((element) => element.text.trim())
            .forEach((element) => {
                const id = this.getRootRelativeOrAbsoluteLink(element, this.url);
                // the cover links to the series as well, without a text
                if (!mangas.has(id)) {
                    mangas.set(id, { id, title: element.text.trim() });
                }
            });
        return [...mangas.values()];
    }

    async _getListPage(page) {
        const uri = new URL('/Genre/All/' + page, this.url);
        return this.fetchDOM(new Request(uri, this.requestOptions), undefined, 3);
    }

    async _getChapters(manga) {
        let uri = new URL(manga.id, this.url);
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, 'div.manga_series_list tr td:first-of-type a');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.text.replace(manga.title, '').trim(),
                language: '',
            };
        });
    }

    async _getPages(chapter) {
        let uri = new URL(chapter.id, this.url);
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, 'source#gohere[src]');
        return data.map((element) => this.getAbsolutePath(element, request.url));
    }
}

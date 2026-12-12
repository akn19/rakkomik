import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

// the entries of a page of the catalog
const ENTRIES =
    'div.page-item h3 a, div.page-item-detail h3 a, div.home-item h3 a, div.manga-item h3 a';

// The website runs a Yii2 copy of the markup of Madara (as the YiiMadara theme of Keiyoushi reads it)
export default class MangaDNA extends Connector {
    constructor() {
        super();
        super.id = 'mangadna';
        super.label = 'MangaDNA';
        this.tags = ['manga', 'webtoon', 'english'];
        this.url = 'https://mangadna.com';
        this.requestOptions.headers.set('x-referer', this.url);
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [heading] = await this.fetchDOM(request, '.post-title h1');
        // some headings hold an "18+" badge besides the title
        const title = [...heading.childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent)
            .join('')
            .trim();
        return new Manga(this, uri.pathname, title || heading.textContent.trim());
    }

    // a page of the catalog (/manga/page/<n>), by name
    async _getMangasFromPage(page) {
        const uri = new URL(`/manga/page/${page}`, this.url);
        uri.searchParams.set('orderby', 'alphabet');
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        const numbers = [...body.querySelectorAll('#blog-pager a[href]')]
            .map((link) =>
                parseInt((link.getAttribute('href').match(/\/page\/(\d+)/) || [])[1], 10),
            )
            .filter(Number.isFinite);
        return {
            mangas: [...body.querySelectorAll(ENTRIES)].map((link) => ({
                id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                title: link.textContent.trim(),
            })),
            last: Math.max(page, ...numbers),
            next: Boolean(body.querySelector('#blog-pager li.next a')),
        };
    }

    async _getMangas() {
        const pages = [await this._getMangasFromPage(1)];
        for (;;) {
            const known = Math.max(...pages.map((entry) => entry.last));
            const tail = pages[pages.length - 1];
            if (known > pages.length) {
                // the website takes 2 requests a second (Keiyoushi)
                const rest = await inParallel(
                    pagesFrom(pages.length + 1, known),
                    (page) => this._getMangasFromPage(page),
                    { concurrency: 2, perSecond: 2, wait: (ms) => this.wait(ms) },
                );
                pages.push(...rest);
            } else if (tail.next && tail.mangas.length) {
                pages.push(await this._getMangasFromPage(pages.length + 1));
            } else {
                break;
            }
        }
        const seen = new Set();
        return pages
            .flatMap((entry) => entry.mangas)
            .filter((manga) => manga.title && !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'ul.row-content-chapter li');
        return data
            .map((item) => item.querySelector('a[href]'))
            .filter(Boolean)
            .map((link) => ({
                id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                title: link.textContent.replace(manga.title, '').trim() || link.textContent.trim(),
            }));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, '.read-content source');
        return data
            .map((image) =>
                (image.getAttribute('data-src') || image.getAttribute('src') || '').trim(),
            )
            .filter(Boolean)
            .map((link) => new URL(link, request.url).href);
    }
}

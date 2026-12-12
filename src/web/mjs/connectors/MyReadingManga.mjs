import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

export default class MyReadingManga extends Connector {
    constructor() {
        super();
        super.id = 'myreadingmanga';
        super.label = 'MyReadingManga';
        this.tags = ['manga', 'english'];
        this.url = 'https://myreadingmanga.info';
        // the posts of the website in English (the website lists every language on its own page)
        this.path = '/lang/english';
    }

    // the title without the author and the language: "[Author] Title (Language)" => "Title"
    _cleanTitle(text) {
        const title = text.replace(/\[[^\]]*\]/g, '');
        const index = title.lastIndexOf('(');
        return (index >= 0 ? title.slice(0, index) : title).trim();
    }

    async _getMangaFromURI(uri) {
        const id = uri.pathname.replace(/\/\d+\/?$/, '/');
        const request = new Request(new URL(id, this.url), this.requestOptions);
        const [body] = await this.fetchDOM(request, 'body');
        const heading = body.querySelector('h1.entry-title') || body.querySelector('h1');
        return new Manga(this, id, this._cleanTitle(heading.textContent));
    }

    async _getMangas() {
        // the pagination names the pages up to the last one; when it names only the next few, they are followed
        const pages = [await this._getMangasFromPage(1)];
        for (;;) {
            const known = Math.max(...pages.map((entry) => entry.last));
            const tail = pages[pages.length - 1];
            if (known > pages.length) {
                pages.push(
                    ...(await inParallel(
                        pagesFrom(pages.length + 1, known),
                        (page) => this._getMangasFromPage(page),
                        {
                            concurrency: 2,
                            perSecond: 2,
                            wait: (ms) => this.wait(ms),
                        },
                    )),
                );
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

    async _getMangasFromPage(page) {
        const uri = new URL(this.path + (page > 1 ? `/page/${page}/` : ''), this.url);
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        // video posts have no pages to read
        const mangas = [...body.querySelectorAll('article:not(.category-video)')]
            .map((article) => article.querySelector('a[rel]'))
            .filter((link) => link)
            .map((link) => ({
                id: this.getRootRelativeOrAbsoluteLink(link, uri.href),
                title: this._cleanTitle(link.textContent),
            }));
        const numbers = [...body.querySelectorAll('.pagination a, .archive-pagination a')]
            .map((element) =>
                parseInt(
                    ((element.getAttribute('href') || '').match(/\/page\/(\d+)/) || [])[1],
                    10,
                ),
            )
            .filter(Number.isFinite);
        return {
            mangas,
            last: Math.max(page, ...numbers),
            next: Boolean(body.querySelector('li.pagination-next')),
        };
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        // the parts of a post are its pages (<post>/2/, <post>/3/, ...), the pagination may hide the ones in the middle
        const data = await this.fetchDOM(request, 'a[class="page-numbers"]');
        const last = data.length ? parseInt(data[data.length - 1].textContent.trim(), 10) : NaN;
        const chapters = [{ id: manga.id, title: 'Part 1', language: '' }];
        for (let part = 2; part <= (Number.isFinite(last) ? last : 1); part++) {
            chapters.push({
                id: manga.id.replace(/\/?$/, '/') + part + '/',
                title: 'Part ' + part,
                language: '',
            });
        }
        return chapters.reverse();
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(
            request,
            'div.entry-content source, div.separator source[data-src]',
        );
        const images = data
            .map((element) => this._getImage(element))
            .filter((link) => link)
            .map((link) => new URL(link, request.url).href);
        return [...new Set(images)].map((url) =>
            this.createConnectorURI({ url, referer: request.url }),
        );
    }

    // the image is in the first of these attributes that names an image file (the others are lazy-load placeholders)
    _getImage(element) {
        const extension = /\.(jpg|png|jpeg|webp)/;
        for (const attribute of ['data-src', 'data-cfsrc', 'src']) {
            const value = element.getAttribute(attribute);
            if (value && extension.test(value)) {
                return value;
            }
        }
        return element.getAttribute('data-lazy-src');
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', payload.referer);
        const response = await fetch(request);
        const data = await this._blobToBuffer(await response.blob());
        this._applyRealMime(data);
        return data;
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

// the chapters that the API hands out per page
const CHAPTERS_PER_PAGE = 30;

/**
 * The website as the ManhuaTop extension of Keiyoushi reads it: its API takes the path of the page it serves,
 * /api/discovery the pages of the directory (/series/), /api/reader the chapters of a series and the images of a chapter.
 */
export default class TopManhua extends Connector {
    constructor() {
        super();
        super.id = 'topmanhua';
        super.label = 'ManhuaTop';
        this.tags = ['webtoon', 'english'];
        this.url = 'https://manhuatop.org';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    // the answer of the API for the page of the website at `path`
    async _fetchAPI(endpoint, path, resource) {
        const uri = new URL('/api/' + endpoint, this.url);
        if (resource) {
            uri.searchParams.set('resource', resource);
        }
        uri.searchParams.set('path', path);
        const request = new Request(uri, this.requestOptions);
        request.headers.set('accept', 'application/json');
        return this.fetchJSON(request);
    }

    async _getMangaFromURI(uri) {
        // a series: /manhua/<slug>/
        const [, type, slug] = uri.pathname.split('/');
        const id = `/${type}/${slug}/`;
        const request = new Request(new URL(id, this.url), this.requestOptions);
        const [title] = await this.fetchDOM(request, 'h1#manga-title');
        return new Manga(this, id, title.textContent.trim());
    }

    async _getMangas() {
        const mangas = [];
        const known = new Set();
        for (let page = 1, more = true; more; page++) {
            // the order by title keeps a series from moving to another page while the pages are read
            const path = (page > 1 ? `/series/page/${page}/` : '/series/') + '?sort=title';
            const { items, hasMore } = await this._fetchAPI('discovery', path);
            for (const item of items) {
                const id = new URL(item.path, this.url).pathname;
                if (!known.has(id)) {
                    known.add(id);
                    mangas.push({ id, title: item.title.trim() });
                }
            }
            more = hasMore && items.length > 0;
        }
        return mangas;
    }

    async _getChapters(manga) {
        const mangaPath = manga.id.replace(/\/?$/, '/');
        const page = (number) =>
            this._fetchAPI(
                'reader',
                `${mangaPath}?tab=chapters&chapter_page=${number}`,
                'chapters',
            );
        const first = await page(1);
        const rest = await inParallel(
            pagesFrom(2, Math.ceil(first.total / CHAPTERS_PER_PAGE)),
            page,
            // the API allows 4 requests in a second
            { concurrency: 2, perSecond: 4, wait: (ms) => this.wait(ms) },
        );
        const known = new Set();
        return [first, ...rest]
            .flatMap((data) => data.items)
            .filter((item) => {
                // the website shows chapters without a path as "Reader link unavailable", and lists some twice
                if (!item.path || known.has(item.path)) {
                    return false;
                }
                known.add(item.path);
                return true;
            })
            .map((item) => ({
                id: `${mangaPath}${item.slug}/`,
                title: [item.title, item.extra].filter((part) => part && part.trim()).join(' - '),
                language: '',
            }));
    }

    async _getPages(chapter) {
        const { images } = await this._fetchAPI('reader', chapter.id, 'content');
        return images.map((image) => image.url);
    }
}

import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../../engine/Parallel.mjs';

// the attributes that name the image of a page, lazy loading ones first (as the MMRCMS multisrc of Keiyoushi reads them)
const IMAGE_ATTRIBUTES = [
    'data-background-image',
    'data-cfsrc',
    'data-lazy-src',
    'data-src',
    'src',
];

// Theme: My Manga Reader CMS (MMRCMS of Keiyoushi)
export default class MangaReaderCMS extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = ['manga'];
        this.url = undefined;
        this.path = '/';

        this.queryMangas = 'ul.manga-list li a';
        this.queryChapters = 'ul.chapters li:not(.btn) .chapter-title-rtl';
        this.queryPages = 'div#all source.img-responsive';
        this.queryTitleForURI = 'h1.widget-title, h2.widget-title, h2.listmanga-header';
        this.language = '';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const id = uri.pathname + uri.search;
        const data = await this.fetchDOM(request, this.queryTitleForURI);
        return new Manga(this, id, data[0].textContent.trim());
    }

    async _getMangas() {
        let request = new Request(
            new URL(this.path + 'changeMangaList?type=text', this.url),
            this.requestOptions,
        );
        request.headers.set('X-Requested-With', 'XMLHttpRequest');
        let data = await this.fetchDOM(request, this.queryMangas);
        const mangas = data.map((element) => {
            return {
                id: this.getRelativeLink(element),
                title: element.text.trim(),
            };
        });
        // websites of the theme that dropped the list on one page still have the filtered list (the one Keiyoushi reads)
        return mangas.length > 0 ? mangas : this._getMangasFromFilterList();
    }

    // the filtered list of the website, by name and page by page
    async _getMangasFromFilterList() {
        return this._getMangasFromPages(
            (page) => new URL(this.path + `filterList?page=${page}&sortBy=name&asc=true`, this.url),
            'div.media .media-heading a, div.media .manga-heading a',
            (anchor) => ({
                id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                title: anchor.textContent.trim(),
            }),
            '.pagination a[rel="next"]',
        );
    }

    /**
     * The mangas of a list that spans pages: the pages up to the highest number of the pagination at once, then one
     * after the other while the last page links to the next one (a pagination may only name the pages around).
     * @param {(page: number) => URL} link the address of a page of the list
     * @param {string} query the elements of the mangas of a page
     * @param {(element: Element) => {id: string, title: string}} extract the manga of an element
     * @param {string} queryNext the link to the next page
     * @param {string} [queryPages] the numbered links of the pagination
     */
    async _getMangasFromPages(link, query, extract, queryNext, queryPages = '.pagination a') {
        const page = async (number) => {
            const [body] = await this.fetchDOM(
                new Request(link(number), this.requestOptions),
                'body',
            );
            const numbers = body
                ? [...body.querySelectorAll(queryPages)]
                      .map((element) => parseInt(element.textContent.trim(), 10))
                      .filter(Number.isFinite)
                : [];
            return {
                mangas: body ? [...body.querySelectorAll(query)].map(extract) : [],
                last: numbers.length ? Math.max(...numbers) : 0,
                next: Boolean(body && body.querySelector(queryNext)),
            };
        };
        const mangas = [];
        const seen = new Set();
        // the mangas of the pages that were not seen yet, and whether there were any
        const take = (pages) => {
            const added = pages
                .flatMap((entry) => entry.mangas)
                .filter(
                    (manga) =>
                        manga &&
                        manga.id &&
                        manga.title &&
                        !seen.has(manga.id) &&
                        seen.add(manga.id),
                );
            mangas.push(...added);
            return added.length > 0;
        };
        let current = await page(1);
        let number = 1;
        let last = current.last;
        while (take([current])) {
            if (last > number + 1) {
                const pages = await inParallel(pagesFrom(number + 1, last - 1), page, {
                    concurrency: 3,
                    perSecond: 3,
                    wait: (ms) => this.wait(ms),
                });
                take(pages);
                number = last;
            } else if (current.next || last > number) {
                number++;
            } else {
                break;
            }
            current = await page(number);
            last = Math.max(last, current.last);
        }
        return mangas;
    }

    async _getChapters(manga) {
        let request = new Request(new URL(manga.id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, this.queryChapters);
        const seen = new Set();
        return data
            .map((element) => {
                let anchor =
                    element.nodeName.toLowerCase() === 'a' ? element : element.querySelector('a');
                return {
                    id: this.getRelativeLink(anchor),
                    title: element.innerText
                        .replace(/\s*:\s*$/, '')
                        .replace(manga.title, '')
                        .trim(),
                    language: this.language,
                };
            })
            .filter((chapter) => !seen.has(chapter.id) && seen.add(chapter.id));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, this.queryPages);
        return data.map((element) => this._getImageLink(element, request.url)).filter(Boolean);
    }

    // the link of an image; some websites of the theme name it in Base64 behind a protocol (`https://aHR0cHM6Ly9...`)
    _getImageLink(element, base) {
        const link = IMAGE_ATTRIBUTES.map((name) => (element.getAttribute(name) || '').trim()).find(
            Boolean,
        );
        if (!link) {
            return undefined;
        }
        try {
            const decoded = decodeURIComponent(atob(link.replace(/^[a-z]+:\/\//i, '')));
            if (/^(https?:)?\/\//.test(decoded)) {
                return new URL(decoded, base).href;
            }
        } catch {
            // a plain link
        }
        return new URL(link, base).href;
    }
}

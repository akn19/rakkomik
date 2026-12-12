import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../../engine/Parallel.mjs';

// the attributes that name the image of a page (as the FMReader multisrc of Keiyoushi reads them), Base64 when without a dot
const IMAGE_ATTRIBUTES = [
    'data-img',
    'data-original',
    'data-src',
    'data-srcset',
    'data-aload',
    'data-pagespeed-lazy-src',
    'src',
];

// Theme: FlatManga (FMReader of Keiyoushi)
export default class FlatManga extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = [];
        this.url = undefined;
        // the directory of the mangas, read page by page
        this.path = '/manga-list.html';

        this.queryMangaTitle = '.manga-info h1, .manga-info h3';
        // the entries of a page of the directory (an entry is the link itself, or holds it)
        this.queryMangas = 'div.media, .thumb-item-flow';
        this.queryMangaLink = 'h3 a, .series-title a';
        this.queryChapters = 'div#list-chapters p, table.table tr, .list-chapters > a';
        // the link of an entry of the chapters ('' when the entry is the link, which names the chapter in its title)
        this.queryChapterLink = 'a';
        this.queryChapterTitle = undefined;
        this.queryChapterLanguage = 'ul.manga-info h1 span.flag-icon';
        this.queryChapterLanguageClassRX = /flag-icon-([a-zA-Z]+)/;
        this.queryPages = 'source.chapter-img';
        this.language = 'jp';
    }

    // the theme is read with plain requests (an anti-bot check on the way is handled by them): no window is needed
    async _initializeConnector() {}

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, this.queryMangaTitle);
        let id = uri.pathname;
        let title = (data[0].content || data[0].textContent).trim() || data[0].title || '';
        return new Manga(this, id, title);
    }

    async _getMangas() {
        const page = async (number) => {
            const uri = new URL(this.path, this.url);
            uri.searchParams.set('listType', 'pagination');
            uri.searchParams.set('page', number);
            uri.searchParams.set('sort', 'name');
            uri.searchParams.set('sort_type', 'ASC');
            const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
            return {
                mangas: body
                    ? [...body.querySelectorAll(this.queryMangas)]
                          .map((entry) =>
                              entry.matches('a') ? entry : entry.querySelector(this.queryMangaLink),
                          )
                          .filter(Boolean)
                          .map((anchor) => ({
                              id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                              title: (anchor.textContent.trim() || anchor.title || '').trim(),
                          }))
                    : [],
                ...this._getPagination(body, number),
            };
        };
        const mangas = [];
        const seen = new Set();
        // the mangas of the pages that were not seen yet, and whether there were any
        const take = (pages) => {
            const added = pages
                .flatMap((entry) => entry.mangas)
                .filter((manga) => manga.title && !seen.has(manga.id) && seen.add(manga.id));
            mangas.push(...added);
            return added.length > 0;
        };
        // the pages up to the last one the pagination names at once, then one after the other while there is a next one
        let current = await page(1);
        let number = 1;
        let last = current.last;
        while (take([current])) {
            if (last > number + 1) {
                const pages = await inParallel(pagesFrom(number + 1, last - 1), page, {
                    concurrency: 2,
                    perSecond: 2,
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

    /**
     * The pagination of a page of the directory: either a button "Page x of y", or numbered links with a link "»" to
     * the next page.
     */
    _getPagination(body, number) {
        if (!body) {
            return { last: 0, next: false };
        }
        const pageOf = body.querySelector('div.col-lg-9 button.btn-info');
        const counts = pageOf ? pageOf.textContent.match(/(\d+)\D+(\d+)/) : null;
        if (counts) {
            const last = parseInt(counts[2], 10);
            return { last, next: number < last };
        }
        const links = [...body.querySelectorAll('.pagination a')];
        const numbers = links
            .map((link) => parseInt(link.textContent.trim(), 10))
            .filter(Number.isFinite);
        const next = links.some(
            (link) =>
                link.textContent.includes('»') &&
                !link.classList.contains('disabled') &&
                !(link.parentElement && link.parentElement.classList.contains('disabled')),
        );
        return { last: numbers.length ? Math.max(...numbers) : 0, next };
    }

    async _getChapters(manga) {
        let uri = new URL(manga.id, this.url);
        let request = new Request(uri, this.requestOptions);
        let response = await fetch(request);
        if (response.status !== 200) {
            throw new Error(
                `Failed to receive chapter list (status: ${response.status}) - ${response.statusText}`,
            );
        }
        let data = await response.text();
        let dom = this.createDOM(data);
        let language = dom.querySelector(this.queryChapterLanguage);
        let flag = language ? language.className.match(this.queryChapterLanguageClassRX) : null;
        language = flag ? flag[1] : this.language;
        let mangaTitle = manga.title.replace(/\s*-\s*RAW$/, '');
        const seen = new Set();
        return [...dom.querySelectorAll(this.queryChapters)]
            .map((entry) => {
                const element =
                    !this.queryChapterLink || entry.matches('a')
                        ? entry
                        : entry.querySelector(this.queryChapterLink);
                if (!element || !element.getAttribute('href')) {
                    return undefined;
                }
                if (element.dataset.href) {
                    element.setAttribute(
                        'href',
                        element.dataset.href + element.getAttribute('href'),
                    );
                }
                let title = this.queryChapterTitle
                    ? (entry.querySelector(this.queryChapterTitle) || element).textContent
                    : (!this.queryChapterLink && element.title) || element.textContent;
                title = title.replace(manga.title, '');
                //escape all special characters used in Javascript regexes
                title = title.replace(
                    new RegExp(mangaTitle.replace(/[*^.|$?+\-()[\]{}\\/]/g, '\\$&')),
                    '',
                );
                title = title.replace(/^\s*-\s*/, '');
                title = title.replace(/-\s*-\s*Read\s*Online\s*$/, '');
                title = title.trim() || manga.title;
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: title,
                    language: language,
                };
            })
            .filter((chapter) => chapter && !seen.has(chapter.id) && seen.add(chapter.id));
    }

    async _getPages(chapter) {
        let uri = new URL(chapter.id, this.url);
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, this.queryPages);
        return data
            .map((element) => {
                const name = IMAGE_ATTRIBUTES.find((attribute) => element.hasAttribute(attribute));
                const value = name ? element.getAttribute(name).replace(/\s+/g, '') : '';
                if (!value) {
                    return undefined;
                }
                try {
                    return this.getAbsolutePath(
                        value.includes('.') ? value : atob(value),
                        request.url,
                    );
                } catch {
                    // neither a link nor Base64
                    return undefined;
                }
            })
            .filter((url) => url && !url.includes('3282f6a4b7_o') && !url.includes('donate'))
            .map((url) => this.createConnectorURI({ url, referer: request.url }));
    }

    // the images of a chapter want the chapter as referer
    async _handleConnectorURI(payload) {
        const { url, referer } = typeof payload === 'string' ? { url: payload } : payload;
        const request = new Request(url, this.requestOptions);
        request.headers.set('x-referer', referer || this.url + '/');
        const response = await fetch(request);
        const data = await this._blobToBuffer(await response.blob());
        this._applyRealMime(data);
        return data;
    }
}

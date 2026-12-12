import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../../engine/Parallel.mjs';
import { base64ToBytes, bytesToUtf8 } from '../../engine/Crypto.mjs';

// the entries of a page of the directory of mangas (as the MangaThemesia multisrc of Keiyoushi selects them)
const DIRECTORY_ENTRIES = '.listupd .bs .bsx a, .utao .uta .imgu a, .listo .bs .bsx a';
// the links of the pagination of the directory: numbered ones, or a link to the next page only
const DIRECTORY_PAGES = 'div.pagination a.page-numbers, div.pagination span.page-numbers';
const DIRECTORY_NEXT = 'div.pagination .next, div.hpage .r';
// the entries of the list of chapters of the theme (MangaThemesia of Keiyoushi), for pages without the default list
const CHAPTER_ENTRIES =
    'div.bxcl li, div.cl li, #chapterlist li, ul li:has(div.chbox):has(div.eph-num)';
const CHAPTER_ENTRY_TITLE = '.lch a, .chapternum';
// the title of a manga on its page: the block of the details, then its title (MangaThemesia of Keiyoushi)
const SERIES_DETAILS = 'div.bigcontent, div.animefull, div.main-info, div.postbody';
const SERIES_TITLE = '.entry-title, .ts-breadcrumb li:last-child span';
// the attributes of an image of a chapter, lazy ones first; `original` is an older lazy loader of the theme
const IMAGE_ATTRIBUTES = ['data-lazy-src', 'data-src', 'data-cfsrc', 'original', 'src'];
// the images that the reader of the theme gets in a script: `ts_reader.run({..."images":[...]})`
const READER_IMAGES = /["']?(?:images|imageUrls)["']?\s*[:=]\s*(\[.*?\])/;
// the script of the reader, when the website gives it base64 encoded ("ts_reader.run({")
const READER_SCRIPT = 'script[src^="data:text/javascript;base64,dHNfcmVhZGVyLnJ1bih7"]';

// Theme: https://themesia.com/mangastream-wordpress-theme/
export default class WordPressMangastream extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = [];
        this.url = undefined;
        this.path = '/list/';

        this.queryMangas = 'div#content div.soralist ul li a.series';
        this.queryChapters = 'div#chapterlist ul li div.eph-num a';
        this.queryChaptersTitle = 'span.chapternum';
        this.queryChaptersTitleBloat = undefined;
        // `img` here is `source` in a page that went through fetchDOM (see `_getPages`)
        this.queryPages = 'div#readerarea img';
        this.querMangaTitleFromURI = 'div#content div.postbody article h1';
        // the pages of the directory that start in a second (the rate limit of the website)
        this.requestsPerSecond = 3;
    }

    async _getMangas() {
        let request = new Request(new URL(this.path, this.url), this.requestOptions);
        let mangas = [];
        try {
            const data = await this.fetchDOM(request, this.queryMangas);
            mangas = data.map((element) => {
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                    title: element.title ? element.title.trim() : element.text.trim(),
                };
            });
        } catch (error) {
            // the list on one page is gone (404): the directory, below
            console.warn(
                `The list of ${this.label} is gone, its directory is read instead:`,
                error,
            );
        }
        // many websites of the theme dropped the list on one page (it leads to their home page): their directory then
        return mangas.length > 0 ? mangas : this._getMangasFromDirectory();
    }

    // the directory of the mangas of the website (`/manga` for the list `/manga/list-mode/`)
    get directory() {
        return this.path.replace(/\/list-mode\/?$/, '').replace(/\/+$/, '') || '/manga';
    }

    /**
     * The mangas of the directory of the website, page by page, as the MangaThemesia multisrc of Keiyoushi reads them: all
     * pages at once when the pagination names the last one, one after the other otherwise.
     */
    async _getMangasFromDirectory() {
        const page = async (number) => {
            const uri = new URL(this.directory + '/', this.url);
            uri.searchParams.set('page', number);
            uri.searchParams.set('order', 'title');
            const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
            const entries = body ? [...body.querySelectorAll(DIRECTORY_ENTRIES)] : [];
            const numbers = body
                ? [...body.querySelectorAll(DIRECTORY_PAGES)]
                      .map((element) => parseInt(element.textContent.replace(/\D+/g, ''), 10))
                      .filter(Number.isFinite)
                : [];
            return {
                mangas: entries.map((element) => ({
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: (
                        element.title ||
                        (element.querySelector('.tt') || element).textContent ||
                        ''
                    ).trim(),
                })),
                last: numbers.length ? Math.max(...numbers) : 0,
                next: Boolean(body && body.querySelector(DIRECTORY_NEXT)),
            };
        };
        const first = await page(1);
        let rest = [];
        if (first.last > 1) {
            rest = await inParallel(pagesFrom(2, first.last), page, {
                concurrency: 3,
                perSecond: this.requestsPerSecond,
            });
        } else {
            for (let number = 2, current = first; current.next && current.mangas.length; number++) {
                current = await page(number);
                rest.push(current);
            }
        }
        const seen = new Set();
        return [first, ...rest]
            .flatMap((entry) => entry.mangas)
            .filter((manga) => manga.title && !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        let request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const dom = await this.fetchDOM(request);
        const data = [...dom.querySelectorAll(this.queryChapters)];
        if (data.length === 0) {
            return this._getChaptersFromEntries(dom, manga, request.url);
        }
        return data.map((element) => {
            this.adLinkDecrypt(element);
            if (this.queryChaptersTitleBloat) {
                [...element.querySelectorAll(this.queryChaptersTitleBloat)].forEach((bloat) => {
                    if (bloat.parentElement) {
                        bloat.parentElement.removeChild(bloat);
                    }
                });
            }
            const label = this.queryChaptersTitle
                ? element.querySelector(this.queryChaptersTitle)
                : undefined;
            const title = (label || element).textContent;
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: title.replace(manga.title, '').trim() || manga.title,
            };
        });
    }

    /**
     * The chapters of a page whose list is not the default one of the theme, as the MangaThemesia multisrc of Keiyoushi
     * reads them: every entry of a list of chapters, its first link, and the name of the chapter (or the text of the link).
     */
    _getChaptersFromEntries(dom, manga, base) {
        return [...dom.querySelectorAll(CHAPTER_ENTRIES)]
            .map((entry) => {
                const link = entry.querySelector('a[href]');
                if (!link) {
                    return undefined;
                }
                this.adLinkDecrypt(link);
                const label = entry.querySelector(CHAPTER_ENTRY_TITLE) || link;
                return {
                    id: this.getRootRelativeOrAbsoluteLink(link, base),
                    title:
                        label.textContent.replace(/\s+/g, ' ').replace(manga.title, '').trim() ||
                        manga.title,
                };
            })
            .filter(Boolean);
    }

    /**
     * The images of a chapter, as the MangaThemesia multisrc of Keiyoushi reads them from the page: the images of the
     * reader, or else the list that the script of the reader gets (`ts_reader.run`). A page that has neither builds its
     * reader in some other way: it is then loaded in a window, which runs it.
     */
    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const request = new Request(uri, this.requestOptions);
        const dom = await this.fetchDOM(request);
        let data = this._getPagesFromImages(dom);
        if (data.length === 0) {
            data = this._getPagesFromReader(dom);
        }
        if (data.length === 0) {
            data = await this._getPagesFromWindow(request);
        }
        // HACK: bypass 'i0.wp.com' image CDN to ensure original images are loaded directly from host
        return data
            .filter((link) => link && !link.startsWith('data:'))
            .map((link) => this.getAbsolutePath(link, request.url).replace(/\/i\d+\.wp\.com/, ''))
            .filter((link) => !link.includes('histats.com'));
    }

    // the images of the reader in a page that went through fetchDOM, which turned every `img` into a `source`
    _getPagesFromImages(dom) {
        const query = this.queryPages.replace(/(^|[\s>+~,(])img(?![\w-])/g, '$1source');
        return [...dom.querySelectorAll(query)]
            .map((image) => {
                const attribute = IMAGE_ATTRIBUTES.find((name) =>
                    (image.getAttribute(name) || '').trim(),
                );
                return attribute ? image.getAttribute(attribute).trim() : '';
            })
            .filter((link) => link && !link.startsWith('data:'));
    }

    // the list of images in the script of the reader (in the page, or base64 encoded as the source of a script)
    _getPagesFromReader(dom) {
        const encoded = dom.querySelector(READER_SCRIPT);
        const scripts = encoded
            ? bytesToUtf8(base64ToBytes(encoded.getAttribute('src').split('base64,').pop()))
            : [...dom.querySelectorAll('script')].map((script) => script.textContent).join('\n');
        const match = scripts.match(READER_IMAGES);
        try {
            const images = match ? JSON.parse(match[1]) : [];
            return Array.isArray(images) ? images.filter((link) => typeof link === 'string') : [];
        } catch {
            return [];
        }
    }

    async _getPagesFromWindow(request) {
        const script = `
            new Promise((resolve, reject) => {
                if(window.ts_reader && ts_reader.params.sources) {
                    resolve(ts_reader.params.sources.shift().images);
                } else {
                    setTimeout(() => {
                        try {
                            const images = [...document.querySelectorAll('${this.queryPages}')];
                            resolve(images.map(image => image.dataset['lazySrc'] || image.dataset['src'] || image.getAttribute('original') ||  image.src));
                        } catch(error) {
                            reject(error);
                        }
                    }, 2500);
                }
            });
        `;
        return Engine.Request.fetchUI(request, script);
    }

    /**
     * The manga of an address of the website. A chapter leads to its manga (`.allc a`, as the MangaThemesia multisrc of
     * Keiyoushi follows it), and the title is the one of the theme when the page has no `querMangaTitleFromURI`.
     */
    async _getMangaFromURI(uri) {
        let request = new Request(new URL(uri), this.requestOptions);
        let dom = await this.fetchDOM(request);
        const series = dom.querySelector('.allc a[href]');
        if (series && !dom.querySelector(this.querMangaTitleFromURI)) {
            request = new Request(this.getAbsolutePath(series, request.url), this.requestOptions);
            dom = await this.fetchDOM(request);
        }
        const details = dom.querySelector(SERIES_DETAILS);
        const title =
            dom.querySelector(this.querMangaTitleFromURI) ||
            (details && details.querySelector(SERIES_TITLE));
        return new Manga(this, new URL(request.url).pathname, title.textContent.trim());
    }
}

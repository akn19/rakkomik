import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../../engine/Parallel.mjs';

// the entries of a page of the directory of mangas (as the MangaThemesia multisrc of Keiyoushi selects them)
const DIRECTORY_ENTRIES = '.listupd .bs .bsx a, .utao .uta .imgu a, .listo .bs .bsx a';
// the links of the pagination of the directory: numbered ones, or a link to the next page only
const DIRECTORY_PAGES = 'div.pagination a.page-numbers, div.pagination span.page-numbers';
const DIRECTORY_NEXT = 'div.pagination .next, div.hpage .r';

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
        this.queryPages = 'div#readerarea img[src]:not([src=""])';
        this.querMangaTitleFromURI = 'div#content div.postbody article h1';
    }

    async _getMangas() {
        let request = new Request(new URL(this.path, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, this.queryMangas);
        const mangas = data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: element.title ? element.title.trim() : element.text.trim(),
            };
        });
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
                perSecond: 3,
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
        let data = await this.fetchDOM(request, this.queryChapters);
        return data.map((element) => {
            this.adLinkDecrypt(element);
            if (this.queryChaptersTitleBloat) {
                [...element.querySelectorAll(this.queryChaptersTitleBloat)].forEach((bloat) => {
                    if (bloat.parentElement) {
                        bloat.parentElement.removeChild(bloat);
                    }
                });
            }
            const title = this.queryChaptersTitle
                ? element.querySelector(this.queryChaptersTitle).textContent
                : element.text;
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: title.replace(manga.title, '').trim() || manga.title,
            };
        });
    }

    async _getPages(chapter) {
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
        const uri = new URL(chapter.id, this.url);
        let request = new Request(uri, this.requestOptions);
        let data = await Engine.Request.fetchUI(request, script);
        // HACK: bypass 'i0.wp.com' image CDN to ensure original images are loaded directly from host
        return data
            .map((link) => this.getAbsolutePath(link, request.url).replace(/\/i\d+\.wp\.com/, ''))
            .filter((link) => !link.includes('histats.com'));
    }

    async _getMangaFromURI(uri) {
        const request = new Request(new URL(uri), this.requestOptions);
        const data = await this.fetchDOM(request, this.querMangaTitleFromURI);
        return new Manga(this, uri.pathname, data[0].textContent.trim());
    }
}

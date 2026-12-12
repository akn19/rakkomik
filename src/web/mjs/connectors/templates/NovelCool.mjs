import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../../engine/Parallel.mjs';

// pages of the list asked for at the same time: the list of a language has thousands of titles, one page after the other
// took minutes
const LIST_BATCH = 4;
// a page that sends the reader on with a script (as the NovelCool extension of Keiyoushi follows it)
const SCRIPT_REDIRECT = /window\.location\.href\s*=\s*["']([^"']+)["']/;
// the images of a chapter, all of them in the script of the reader of the image server
const ALL_IMAGES = /all_imgs_url\s*:\s*\[([\s\S]*?)\]/;
// a link in quotes, its slashes escaped or not
const QUOTED_LINK = /["'](https?:(?:\\?\/){2}[^"']+)["']/g;

export default class NovelCool extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = undefined;
        this.url = undefined;

        this.manga_selector = 'div.book-list div.book-info a';
        this.manga_page_query = '/category/index_{page}.html'; // {page} will get replaced with the current page number
        this.chapter_selector = 'div.chapter-item-list a';
        this.page_selector = '.mangaread-pagenav > .sl-page, select.sl-page';
        this.image_selector =
            'source.mangaread-manga-pic, div.pic_box source.manga_pic, source.manga_pic';
        this.server_selector = 'a.vision-button';
        this.uri_title_selector = 'h1.bookinfo-title, h1.book-headline-name';
        this.text_novel_selector = 'p.chapter-start-mark';

        this.novelContentQuery = 'div.chapter-reading-section.position-relative';
        this.novelObstaclesQuery = 'div.chapter-section-report.model-trigger';
    }

    async _getMangas() {
        // the titles of a page of the list, or nothing when the website led to another page (the page is past the last one)
        const page = async (number) => {
            const uri = new URL(this.manga_page_query.replace('{page}', number), this.url);
            const response = await fetch(new Request(uri, this.requestOptions));
            if (new URL(response.url).pathname !== uri.pathname) {
                return [];
            }
            const dom = this.createDOM(await response.text());
            return [...dom.querySelectorAll(this.manga_selector)].map((manga) => ({
                id: this.getRootRelativeOrAbsoluteLink(manga, this.url),
                title: manga.title.trim(),
            }));
        };
        const mangas = new Map();
        for (let first = 1; ; first += LIST_BATCH) {
            const batch = await inParallel(pagesFrom(first, first + LIST_BATCH - 1), page, {
                concurrency: LIST_BATCH,
                // the NovelCool extension of Keiyoushi asks the website once a second
                perSecond: 1,
                wait: (ms) => this.wait(ms),
            });
            for (const entries of batch) {
                // the end of the list: no page any more, or a page that only repeats titles of the pages before it
                const fresh = entries.filter((manga) => !mangas.has(manga.id));
                if (fresh.length === 0) {
                    return [...mangas.values()];
                }
                fresh.forEach((manga) => mangas.set(manga.id, manga));
            }
        }
    }

    async _getChapters(manga) {
        let request = new Request(new URL(manga.id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, this.chapter_selector);
        return data.map((chapter) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(chapter, this.url),
                title: chapter.title.trim(),
            };
        });
    }

    /**
     * Load a page of a chapter.
     * @returns {Promise<{ url: string, text: string, dom: HTMLElement }>}
     */
    async _fetchChapterPage(request) {
        const response = await fetch(request);
        const text = await response.text();
        return { url: response.url, text, dom: this.createDOM(text) };
    }

    // the page the script of a page sends the reader to, or the page itself when it shows the chapter already
    async _followScript(page) {
        const shown =
            ALL_IMAGES.test(page.text) ||
            page.dom.querySelector(this.server_selector) ||
            page.dom.querySelector(this.page_selector);
        const redirect = shown
            ? undefined
            : [...page.dom.querySelectorAll('script:not([src])')]
                  .map((script) => script.textContent.match(SCRIPT_REDIRECT))
                  .find(Boolean);
        if (!redirect) {
            return page;
        }
        const request = new Request(new URL(redirect[1], page.url), this.requestOptions);
        request.headers.set('x-referer', page.url);
        return this._fetchChapterPage(request);
    }

    async _getPages(chapter) {
        let request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        let page = await this._fetchChapterPage(request);

        if (page.dom.querySelector(this.text_novel_selector)) {
            return [
                await Engine.Request.fetchNovel(request, this.novelContentQuery, {
                    obstacles: this.novelObstaclesQuery,
                }),
            ];
        }

        // a chapter of images may send the reader on with a script, and then to a page of another website to choose the
        // image server from (as the NovelCool extension of Keiyoushi reads it)
        page = await this._followScript(page);
        const server = page.dom.querySelector(this.server_selector);
        if (server) {
            const next = new Request(
                new URL(server.getAttribute('href'), page.url),
                this.requestOptions,
            );
            next.headers.set('x-referer', page.url);
            page = await this._followScript(await this._fetchChapterPage(next));
        }

        const script = page.text.match(ALL_IMAGES);
        const images = script
            ? [...script[1].matchAll(QUOTED_LINK)].map((match) => match[1].replace(/\\\//g, '/'))
            : [];
        if (images.length > 0) {
            return images.map((image) => this.createConnectorURI({ image }));
        }

        // one page of the website for each image
        const select = page.dom.querySelector(this.page_selector);
        return [...(select ? select.querySelectorAll('option') : [])].map((option) =>
            this.createConnectorURI(new URL(option.value, page.url).href),
        );
    }

    async _handleConnectorURI(payload) {
        let image = payload.image;
        // a page of the website that shows one image
        if (typeof payload === 'string') {
            const request = new Request(new URL(payload, this.url), this.requestOptions);
            const [element] = await this.fetchDOM(request, this.image_selector);
            if (!element) {
                throw new Error(`No image found on the page "${request.url}"!`);
            }
            const link =
                element.getAttribute('lazy_url') ||
                element.getAttribute('data-src') ||
                element.getAttribute('src');
            image = new URL(link, request.url).href;
        }
        // the images are asked for from the website, as the NovelCool extension of Keiyoushi does
        const request = new Request(image, this.requestOptions);
        request.headers.set('x-referer', new URL(this.url).origin + '/');
        const response = await fetch(request);
        const data = await this._blobToBuffer(await response.blob());
        this._applyRealMime(data);
        return data;
    }

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, this.uri_title_selector);
        let id = this.getRootRelativeOrAbsoluteLink(uri.href, this.url);
        let title = data[0].textContent.trim();
        return new Manga(this, id, title);
    }
}

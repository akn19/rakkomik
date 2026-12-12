import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * DoujinHentai (doujinhentai.net), as the DoujinHentai extension of Keiyoushi reads it (src/es/doujinhentai of
 * keiyoushi/extensions-source, 2026-12): the library is the list /lista-manga-hentai?page=<n>, the chapters are on the
 * page of a manga (/manga-hentai/<slug>), and the reader of a chapter has its images in the script `const pageUrls`, or
 * shows them itself (all at once, or one at a time).
 */

const MANGA_ENTRIES = 'div.group.bg-white.rounded-2xl a.block';
const CHAPTER_ENTRIES = 'div.flex.items-center.gap-4.p-3.mb-2.border.rounded-lg';

export default class DoujinHentai extends Connector {
    constructor() {
        super();
        super.id = 'doujinhentai';
        super.label = 'DoujinHentai';
        this.tags = ['hentai', 'spanish'];
        this.url = 'https://doujinhentai.net';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.split('/')[2];
        const request = new Request(
            new URL(`/manga-hentai/${slug}`, this.url),
            this.requestOptions,
        );
        const dom = await this.fetchDOM(request);
        const title = dom.querySelector('main#main-content h1') || dom.querySelector('h1');
        return new Manga(this, `/manga-hentai/${slug}`, title.textContent.trim());
    }

    async _getMangasFromPage(page) {
        const uri = new URL('/lista-manga-hentai', this.url);
        uri.searchParams.set('page', page);
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        const mangas = [...body.querySelectorAll(MANGA_ENTRIES)]
            .map((element) => {
                const title = element.querySelector('h3.font-bold');
                return title
                    ? {
                          id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                          title: title.textContent.trim(),
                      }
                    : null;
            })
            .filter(Boolean);
        // the highest page that the pagination names
        const last = Math.max(
            page,
            ...[...body.querySelectorAll('a[href*="page="]')].map(
                (link) =>
                    Number(new URL(link.getAttribute('href'), uri).searchParams.get('page')) || 0,
            ),
        );
        return { mangas, last, next: !!body.querySelector('a[rel="next"]') };
    }

    async _getMangas() {
        const first = await this._getMangasFromPage(1);
        const pages = [first];
        if (first.last > 1) {
            pages.push(
                ...(await inParallel(
                    pagesFrom(2, first.last),
                    (page) => this._getMangasFromPage(page),
                    { wait: this.wait.bind(this) },
                )),
            );
        } else {
            // a pagination without numbers: from one page to the next
            for (let page = 2, next = first.next; next; page++) {
                const current = await this._getMangasFromPage(page);
                pages.push(current);
                next = current.next && current.mangas.length > 0;
            }
        }
        const known = new Set();
        return pages
            .flatMap((page) => page.mangas)
            .filter((manga) => !known.has(manga.id) && known.add(manga.id));
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, CHAPTER_ENTRIES);
        return data
            .map((element) => {
                const link =
                    element.querySelector('div.flex-1 > a.font-bold') ||
                    element.querySelector('div.flex-1 a');
                if (!link) {
                    return null;
                }
                const name = link.textContent.trim().replace(/^Leer\s+/, '');
                const subtitle = element.querySelector('div.flex-1 div.text-sm.font-medium');
                const extra = subtitle ? subtitle.textContent.trim() : '';
                return {
                    id: this.getRootRelativeOrAbsoluteLink(link, request.url),
                    title: extra && extra !== name ? `${name}: ${extra}` : name,
                };
            })
            .filter(Boolean);
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const dom = await this.fetchDOM(request);
        // the images in the script of the reader: const pageUrls = {"1":"https:\/\/...",...};
        const script = [...dom.querySelectorAll('script')]
            .map((element) => element.textContent)
            .find((text) => text.includes('pageUrls'));
        const urls = script && script.match(/const pageUrls\s*=\s*(\{[^;]+\})/);
        if (urls) {
            const pages = [...urls[1].matchAll(/"(\d+)"\s*:\s*"([^"]+)"/g)]
                .sort((a, b) => a[1] - b[1])
                .map(([, , url]) => url.replace(/\\\//g, '/'));
            if (pages.length > 0) {
                return pages;
            }
        }
        // the images that the reader shows all at once, or one at a time
        let images = [
            ...dom.querySelectorAll('div#vertical-pages-container div[data-page] source'),
        ];
        if (images.length === 0) {
            images = [...dom.querySelectorAll('div.single-page-mode source.manga-image')];
        }
        return images.map((image) => this.getAbsolutePath(image, request.url));
    }
}

import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../../engine/Parallel.mjs';

/*
 * The WordPress theme of KomikIndo (komikindo.ch, bacakomik.my), as the komikindo multisrc of Keiyoushi reads it
 * (lib-multisrc/komikindo of keiyoushi/extensions-source, 2026-12): the mangas from the pages of the list
 * (`/<listPath>/page/<n>/`, div.animepost), the chapters from #chapter_list of a manga, the pages from the images of a
 * chapter whose alt names the chapter (data-lazy-src or src). The images of a page are `source` elements for a
 * connector (see Connector.createDOM), so the selectors name `source` where the website has `img`.
 */

const LIST_ENTRIES = 'div.animepost';
const LIST_PAGES = 'div.pagination a.page-numbers, div.pagination span.page-numbers';
const LIST_NEXT = 'a.next.page-numbers';

export default class KomikIndoTheme extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = [];
        this.url = undefined;
        // the path of the list of mangas (Keiyoushi: mangaListPath)
        this.listPath = '/daftar-manga';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(new URL(uri.pathname, this.url), this.requestOptions);
        const [title] = await this.fetchDOM(request, 'h1.entry-title');
        return new Manga(this, uri.pathname, title.textContent.replace(/^\s*Komik\s+/i, '').trim());
    }

    async _getListPage(number) {
        const path =
            this.listPath.replace(/\/+$/, '') + '/' + (number > 1 ? `page/${number}/` : '');
        const request = new Request(new URL(path, this.url), this.requestOptions);
        const [body] = await this.fetchDOM(request, 'body');
        const mangas = body
            ? [...body.querySelectorAll(LIST_ENTRIES)]
                  .map((entry) => {
                      const link = entry.querySelector('div.animposx > a');
                      const title = entry.querySelector('.tt');
                      return link && title
                          ? {
                                id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                                title: title.textContent.trim(),
                            }
                          : null;
                  })
                  .filter(Boolean)
            : [];
        const numbers = body
            ? [...body.querySelectorAll(LIST_PAGES)]
                  .map((element) => parseInt(element.textContent.replace(/\D+/g, ''), 10))
                  .filter(Number.isFinite)
            : [];
        return {
            mangas,
            last: numbers.length ? Math.max(...numbers) : 0,
            next: Boolean(body && body.querySelector(LIST_NEXT)),
        };
    }

    async _getMangas() {
        const first = await this._getListPage(1);
        let rest = [];
        if (first.last > 1) {
            // Keiyoushi asks 12 pages in 3 seconds
            rest = await inParallel(
                pagesFrom(2, first.last),
                (number) => this._getListPage(number),
                {
                    concurrency: 3,
                    perSecond: 4,
                },
            );
        } else {
            for (let number = 2, current = first; current.next && current.mangas.length; number++) {
                current = await this._getListPage(number);
                rest.push(current);
            }
        }
        const seen = new Set();
        return [first, ...rest]
            .flatMap((entry) => entry.mangas)
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const links = await this.fetchDOM(request, '#chapter_list li .lchx a');
        return links.map((link) => ({
            id: this.getRootRelativeOrAbsoluteLink(link, this.url),
            title: link.textContent.replace(/\s+/g, ' ').trim(),
        }));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const images = await this.fetchDOM(request, 'div:has(> source[alt*="Chapter"]) > source');
        return images
            .map((image) => image.dataset.lazySrc || image.getAttribute('src'))
            .filter(Boolean)
            .map((link) => this.getAbsolutePath(link, request.url));
    }
}

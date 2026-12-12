import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';
import { base64ToBytes, bytesToUtf8 } from '../engine/Crypto.mjs';

/*
 * HentaiRead (hentairead.com), as the Hentairead extension of Keiyoushi reads it (src/en/hentairead of
 * keiyoushi/extensions-source, 2026-12): the library is /hentai/page/<n>/, a gallery is one chapter unless it belongs to
 * a collection (then each gallery of the collection is one), and the reader (<gallery>english/p/1/) has the images in a
 * base64 JSON of its script #single-chapter-js-before, below the base address of #single-chapter-js-extra.
 */

export default class HentaiRead extends Connector {
    constructor() {
        super();
        super.id = 'hentairead';
        super.label = 'HentaiRead';
        this.tags = ['hentai', 'english'];
        this.url = 'https://hentairead.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangaFromURI(uri) {
        const id = `/hentai/${uri.pathname.split('/')[2]}/`;
        const request = new Request(new URL(id, this.url), this.requestOptions);
        const dom = await this.fetchDOM(request);
        const title = dom.querySelector('div.manga-titles h1') || dom.querySelector('h1');
        return new Manga(this, id, this._ownText(title));
    }

    // the text of the element without the one of its children (badges)
    _ownText(element) {
        const own = [...element.childNodes]
            .filter((node) => node.nodeType === 3)
            .map((node) => node.textContent)
            .join('')
            .trim();
        return own || element.textContent.trim();
    }

    async _getMangasFromPage(page) {
        const uri = new URL(page > 1 ? `/hentai/page/${page}/` : '/hentai/', this.url);
        uri.searchParams.set('sortby', 'new');
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        const mangas = [...body.querySelectorAll('.manga-item a.manga-item__link')].map((link) => ({
            id: this.getRootRelativeOrAbsoluteLink(link, uri.href),
            title: this._ownText(link),
        }));
        // the highest page that the pagination names
        const last = Math.max(
            page,
            ...[...body.querySelectorAll('a[href*="/page/"]')].map((link) => {
                const found = link.getAttribute('href').match(/\/hentai\/page\/(\d+)\//);
                return found ? Number(found[1]) : 0;
            }),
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
            // a pagination without the last page: from one page to the next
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
        const dom = await this.fetchDOM(request);
        const collection = dom.querySelector('div.collection-listing > div');
        if (!collection) {
            return [{ id: manga.id, title: manga.title }];
        }
        return [...collection.querySelectorAll('div.manga-item')]
            .map((element) => {
                const link = element.querySelector('a.manga-item__link');
                const badge = element.querySelector('div.collection-badge');
                const number = badge ? parseFloat(badge.textContent) : NaN;
                return {
                    number: Number.isFinite(number) ? number : 1,
                    id: this.getRootRelativeOrAbsoluteLink(link, request.url),
                    title: `${Number.isFinite(number) ? number : 1} - ${link.textContent.trim()}`,
                };
            })
            .sort((a, b) => b.number - a.number)
            .map(({ id, title }) => ({ id, title }));
    }

    async _getPages(chapter) {
        // the reader of the gallery (older chapters are the address of the reader itself)
        const path = /\/p\/\d+\/?$/.test(chapter.id)
            ? chapter.id
            : chapter.id.replace(/\/?$/, '/english/p/1/');
        const request = new Request(new URL(path, this.url), this.requestOptions);
        const dom = await this.fetchDOM(request);
        const extra = dom.querySelector('[id="single-chapter-js-extra"]');
        const before = dom.querySelector('[id="single-chapter-js-before"]');
        // var chapterExtraData = {"baseUrl":"https:\/\/...",...};
        const base = extra && extra.textContent.match(/= (\{[^;]+)/);
        // window.<name> = '<base64 of {"data":{"chapter":{"images":[{"src":...}]}}}>';
        const encoded = before && before.textContent.match(/(ey[A-Za-z0-9+/=]+)/);
        if (!base || !encoded) {
            throw new Error(
                'The images of the chapter were not found (galleries not in English are not supported)!',
            );
        }
        const { baseUrl } = JSON.parse(base[1]);
        const { data } = JSON.parse(bytesToUtf8(base64ToBytes(encoded[1])));
        return data.chapter.images.map((image) => `${baseUrl}/${image.src}`);
    }
}

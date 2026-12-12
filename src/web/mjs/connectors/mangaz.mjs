import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes, bytesToUtf8 } from '../engine/Crypto.mjs';

/*
 * マンガ図書館Z (www.mangaz.com), as the MangaToshokanZ extension of Keiyoushi reads it (src/ja/mangatoshokanz of
 * keiyoushi/extensions-source, 2026-12): the list comes from the search pages of /title/addpage_renewal (50 titles a
 * page), the chapters from /series/detail/<id> (a single book redirects to /book/detail/<id>), the pages from the base64
 * JSON in `#doc` of the viewer on vw.mangaz.com. Every image is a strip of shuffled tiles that `scramble` puts back.
 */

const VIEWER = 'https://vw.mangaz.com/virgo/view/';
const PAGE_SIZE = 50;

export default class Mangaz extends Connector {
    constructor() {
        super();
        super.id = 'mangaz';
        super.label = 'Manga Library Z (マンガ図書館Z)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://www.mangaz.com';
        // the names of the authors are left blank unless the language is Japanese
        this.requestOptions.headers.set('x-cookie', '_LANG_=ja');
    }

    async _getMangas() {
        const mangas = new Map();
        // the pages may count from 0 or 1: go on until a page is not full
        for (let page = 0, run = true; run; page++) {
            const items = await this._getMangasFromPage(page);
            items.forEach((manga) => mangas.has(manga.id) || mangas.set(manga.id, manga));
            run = items.length >= PAGE_SIZE;
        }
        return [...mangas.values()];
    }

    async _getMangasFromPage(page) {
        const uri = new URL('/title/addpage_renewal', this.url);
        uri.searchParams.set('query', '');
        uri.searchParams.set('page', page);
        const request = new Request(uri, this.requestOptions);
        request.headers.set('X-Requested-With', 'XMLHttpRequest');
        const items = await this.fetchDOM(request, 'body > li');
        return (
            items
                // titles that still wait for the consent of their authors cannot be read
                .filter((item) => !item.querySelector('.iconConsent'))
                .map((item) => {
                    const anchor = item.querySelector('a[href*="/detail/"]');
                    const title = item.querySelector('h2, span.trim, h4');
                    return anchor && title
                        ? {
                              id: '/series/detail/' + anchor.href.split('/').filter(Boolean).pop(),
                              title: title.textContent.trim(),
                          }
                        : undefined;
                })
                .filter(Boolean)
        );
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [element] = await this.fetchDOM(request, 'li.title, .GA4_booktitle');
        // /series/detail/<id>, or /book/detail/<id> of a single book (the series of a user may have another id)
        return new Manga(this, uri.pathname, element.textContent.trim());
    }

    async _getPages(chapter) {
        const id = chapter.id.split('/').filter(Boolean).pop();
        const request = new Request(VIEWER + id, this.requestOptions);
        const [doc] = await this.fetchDOM(request, '#doc');
        if (!doc) {
            throw new Error(`The chapter '${chapter.title}' could not be opened!`);
        }
        const { Location: location, Orders: orders } = JSON.parse(
            bytesToUtf8(base64ToBytes(doc.textContent.trim())),
        );
        const folder = location.base + location.scramble_dir;
        return orders
            .sort((self, other) => self.no - other.no)
            .map((order) =>
                this.createConnectorURI({
                    url: `${folder}/${order.name}`,
                    scramble: order.scramble,
                }),
            );
    }

    async _handleConnectorURI(payload) {
        const response = await fetch(new Request(payload.url, this.requestOptions));
        const blob = await response.blob();
        if (!payload.scramble || !payload.scramble.crops) {
            const data = await this._blobToBuffer(blob);
            this._applyRealMime(data);
            return data;
        }
        const { crops, h, w } = payload.scramble;
        const image = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        for (const crop of crops) {
            ctx.drawImage(image, crop.x2, crop.y2, crop.w, crop.h, crop.x, crop.y, crop.w, crop.h);
        }
        const descrambled = await new Promise((resolve) => {
            canvas.toBlob(
                resolve,
                Engine.Settings.recompressionFormat.value,
                parseFloat(Engine.Settings.recompressionQuality.value) / 100,
            );
        });
        return this._blobToBuffer(descrambled);
    }

    async _getChapters(manga) {
        const response = await fetch(new Request(new URL(manga.id, this.url), this.requestOptions));
        const dom = this.createDOM(await response.text());
        // a single book is redirected to /book/detail/<id>: the book is its only chapter
        if (new URL(response.url).pathname.startsWith('/book/')) {
            const title = dom.querySelector('.GA4_booktitle');
            return [
                {
                    id: VIEWER + new URL(response.url).pathname.split('/').filter(Boolean).pop(),
                    title: title ? title.textContent.trim() : manga.title,
                },
            ];
        }
        return [...dom.querySelectorAll('.itemList li')]
            .map((item) => {
                const anchor = item.querySelector('a');
                const title = item.querySelector('.title');
                return anchor && title
                    ? {
                          id: VIEWER + anchor.href.split('/').filter(Boolean).pop(),
                          title: title.textContent.trim(),
                      }
                    : undefined;
            })
            .filter(Boolean);
    }
}

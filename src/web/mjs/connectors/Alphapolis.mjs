import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes, bytesToBase64 } from '../engine/Crypto.mjs';

/*
 * ALPHAPOLIS, as the extension of Keiyoushi reads it (src/ja/alphapolis of keiyoushi/extensions-source, 2026-12): the
 * list pages of /manga/official/search, the chapters from episodes.json and the images from viewer.json (both POST, with
 * the XSRF-TOKEN cookie of the website as X-XSRF-TOKEN). The images are scrambled: the placeholder PNG of the answer
 * carries one key per image, which places the tiles (port of HaruNeko's AlphaViewer and Keiyoushi's ImageInterceptor).
 */

/**
 * The keys of the images, from the placeholder PNG of viewer.json: after the signature and the IHDR chunk come blocks
 * of a little endian count and count * 8 bytes.
 */
export function extractKeys(placeholder) {
    const base64 = placeholder.includes('base64,')
        ? placeholder.slice(placeholder.indexOf('base64,') + 7)
        : placeholder;
    const raw = base64ToBytes(base64);
    const keys = [];
    let position = 33;
    while (position + 2 <= raw.length) {
        const length = (raw[position] | (raw[position + 1] << 8)) * 8;
        const start = position + 2;
        if (start + length > raw.length) {
            break;
        }
        keys.push(raw.slice(start, start + length));
        position = start + length;
    }
    return keys;
}

export default class Alphapolis extends Connector {
    constructor() {
        super();
        super.id = 'alphapolis';
        super.label = 'ALPHAPOLIS (アルファポリス)';
        this.tags = ['manga', 'japanese', 'hentai'];
        this.url = 'https://www.alphapolis.co.jp';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [title] = await this.fetchDOM(
            request,
            'div.manga-detail-description > div.title > h1, div.manga-detail-description > div.title',
        );
        return new Manga(this, uri.pathname, title.textContent.replace('[R18]', '').trim());
    }

    async _getMangas() {
        const mangas = [];
        for (let page = 1, next = true; next; page++) {
            const uri = new URL('/manga/official/search', this.url);
            uri.searchParams.set('page', page);
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            const links = [...dom.querySelectorAll('.mangas-list .official-manga-panel > a')];
            mangas.push(
                ...links.map((element) => ({
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: element.querySelector('.title').textContent.replace('[R18]', '').trim(),
                })),
            );
            // the last page has no link to the next one
            next = links.length > 0 && !!dom.querySelector('i.fa.fa-angle-double-right');
        }
        return mangas;
    }

    async _getChapters(manga) {
        const mangaId = parseInt(manga.id.split('/').filter(Boolean).pop());
        const { episodes } = await this._post('/manga/official/episodes.json', {
            manga_id: mangaId,
        });
        // the oldest comes first
        return episodes
            .map((episode) => ({
                id: new URL(episode.url, this.url).pathname,
                title: episode.mainTitle.trim(),
            }))
            .reverse();
    }

    async _getPages(chapter) {
        const [mangaId, episodeId] = chapter.id.split('/').filter(Boolean).slice(-2);
        const referer = new URL(chapter.id, this.url).href;
        for (const resolution of ['full_hd', 'standard']) {
            const { page } = await this._post(
                '/manga/official/viewer.json',
                {
                    episode_no: parseInt(episodeId),
                    hide_page: false,
                    manga_sele_id: parseInt(mangaId),
                    preview: false,
                    resolution,
                },
                referer,
            );
            if (page && page.images && page.images.length) {
                const keys = page.placeholder ? extractKeys(page.placeholder) : [];
                return page.images.map((image, index) =>
                    this.createConnectorURI({
                        url: image.url,
                        key: keys[index] ? bytesToBase64(keys[index]) : null,
                    }),
                );
            }
        }
        throw new Error(`The chapter '${chapter.title}' is neither public, nor purchased!`);
    }

    // the token the website sets as cookie, which its own requests send back as header
    async _xsrfToken() {
        const read = async () => {
            const [cookie] = await window.hakuneko.session.getCookies({
                url: this.url,
                name: 'XSRF-TOKEN',
            });
            return cookie ? decodeURIComponent(cookie.value) : null;
        };
        let token = await read();
        if (!token) {
            await this.fetchDOM(
                new Request(new URL('/manga/official/search', this.url), this.requestOptions),
            );
            token = await read();
        }
        if (!token) {
            throw new Error('The website of ALPHAPOLIS gave no XSRF-TOKEN!');
        }
        return token;
    }

    async _post(path, body, referer) {
        const request = new Request(new URL(path, this.url), {
            ...this.requestOptions,
            method: 'POST',
            body: JSON.stringify(body),
            headers: new Headers(this.requestOptions.headers),
        });
        request.headers.set('content-type', 'application/json');
        request.headers.set('accept', 'application/json');
        request.headers.set('x-requested-with', 'XMLHttpRequest');
        request.headers.set('x-xsrf-token', await this._xsrfToken());
        request.headers.set('x-referer', referer || this.url + '/');
        request.headers.set('x-origin', this.url);
        return this.fetchJSON(request);
    }

    async _handleConnectorURI(payload) {
        const response = await fetch(new Request(payload.url, this.requestOptions));
        const blob = await response.blob();
        if (!payload.key) {
            const data = await this._blobToBuffer(blob);
            this._applyRealMime(data);
            return data;
        }
        const image = await createImageBitmap(blob);
        const canvas = this._descramble(image, base64ToBytes(payload.key));
        return this._blobToBuffer(await this._canvasToBlob(canvas));
    }

    // port of the "createData" export of the WASM of the viewer (Keiyoushi's ImageInterceptor)
    _descramble(image, keyBytes) {
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        const key = new DataView(keyBytes.buffer, keyBytes.byteOffset, keyBytes.byteLength);
        const tileSize = key.byteLength >= 8 ? (key.getInt32(4, true) >>> 24) & 0xff : 0;
        const padding = key.byteLength >= 8 ? (key.getInt32(0, true) >>> 27) & 7 : 0;
        const cols = Math.ceil(image.width / tileSize);
        const rows = Math.ceil(image.height / tileSize);
        const doublePadding = padding * 2;
        const baseTile = tileSize - doublePadding;
        const outWidth = image.width - cols * doublePadding;
        const outHeight = image.height - rows * doublePadding;
        if (tileSize === 0 || outWidth <= 0 || outHeight <= 0) {
            context.drawImage(image, 0, 0);
            return canvas;
        }
        canvas.width = outWidth;
        canvas.height = outHeight;
        for (let offset = 0; offset + 8 <= key.byteLength; offset += 8) {
            const v = key.getInt32(offset, true);
            const ha = key.getInt32(offset + 4, true);
            const mirrored = v & 1;
            const rotation = (v >>> 1) & 3; // 0, -90, -180 or -270 degrees
            const destTop = (v >>> 3) & 4095;
            const destLeft = (v >>> 15) & 4095;
            const sourceRow = (ha >>> 8) & 0xff;
            const sourceCol = (ha >>> 16) & 0xff;
            const tileWidth =
                (baseTile !== 0 && Math.floor(destLeft / baseTile) === cols - 1
                    ? outWidth - destLeft
                    : baseTile) + doublePadding;
            const tileHeight =
                (baseTile !== 0 && Math.floor(destTop / baseTile) === rows - 1
                    ? outHeight - destTop
                    : baseTile) + doublePadding;
            const drawWidth = rotation % 2 === 1 ? tileHeight : tileWidth;
            const drawHeight = rotation % 2 === 1 ? tileWidth : tileHeight;
            const sourceX = Math.max(0, Math.min(sourceCol * tileSize, image.width));
            const sourceY = Math.max(0, Math.min(sourceRow * tileSize, image.height));
            const cropWidth = Math.max(0, Math.min(drawWidth, image.width - sourceX));
            const cropHeight = Math.max(0, Math.min(drawHeight, image.height - sourceY));
            if (cropWidth <= 0 || cropHeight <= 0) {
                continue;
            }
            context.save();
            context.translate(
                destLeft - padding + drawWidth / 2,
                destTop - padding + drawHeight / 2,
            );
            context.rotate((-90 * rotation * Math.PI) / 180);
            if (mirrored) {
                context.scale(-1, 1);
            }
            context.drawImage(
                image,
                sourceX,
                sourceY,
                cropWidth,
                cropHeight,
                -cropWidth / 2,
                -cropHeight / 2,
                cropWidth,
                cropHeight,
            );
            context.restore();
        }
        return canvas;
    }

    _canvasToBlob(canvas) {
        return new Promise((resolve) => {
            canvas.toBlob(
                resolve,
                Engine.Settings.recompressionFormat.value,
                parseFloat(Engine.Settings.recompressionQuality.value) / 100,
            );
        });
    }
}

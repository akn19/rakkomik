import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes, bytesToUtf8, sha256Bytes } from '../engine/Crypto.mjs';
import { unzipSync } from 'fflate';

/**
 * AES-CTR with the SHA-256 of `passphrase` as key, the first `size` bytes of `data` starting the counter block
 * (Keiyoushi: aesDecryptWithPrependedIv).
 * @param {Uint8Array} data
 * @param {string} passphrase
 * @param {number} size
 * @returns {Promise<Uint8Array>}
 */
async function decryptCounter(data, passphrase, size) {
    const counter = new Uint8Array(16);
    counter.set(data.slice(0, size));
    const key = await crypto.subtle.importKey(
        'raw',
        sha256Bytes(passphrase),
        { name: 'AES-CTR' },
        false,
        ['decrypt'],
    );
    const plain = await crypto.subtle.decrypt(
        { name: 'AES-CTR', counter, length: 128 },
        key,
        data.slice(size),
    );
    return new Uint8Array(plain);
}

// the image in a tile that is an SVG
function svgImage(bytes) {
    const match = bytesToUtf8(bytes).match(/base64,([0-9a-zA-Z/+=\s]+)/);
    if (!match) {
        throw new Error('The SVG tile of the page holds no image!');
    }
    return base64ToBytes(match[1]);
}

/**
 * The website as the Lura Toon extension of Keiyoushi reads it (the website only answers Brazilian addresses): its API
 * lists the series (/api/obras/) and the chapters of one (/api/obra/<slug>/). The information of a chapter comes
 * encrypted with a token for the reader, each page as an encrypted zip of tiles that are drawn from top to bottom.
 */
export default class RandomScan extends Connector {
    constructor() {
        super();
        super.id = 'randomscan';
        super.label = 'Lura Toon';
        this.tags = ['manga', 'webtoon', 'portuguese'];
        this.url = 'https://luratoons.net';
        this.requestOptions.headers.set('x-referer', this.url + '/');

        // the pages are downloaded one after the other, as on the website
        this.downloads = Promise.resolve();
    }

    async _fetchAPI(path, referer) {
        const request = new Request(new URL('/api/' + path, this.url), {
            ...this.requestOptions,
            cache: 'no-store',
        });
        request.headers.set('accept', 'application/json');
        if (referer) {
            request.headers.set('x-referer', referer);
        }
        const response = await this._countedFetch(request);
        this._checkResponse(response);
        return response;
    }

    _checkResponse(response) {
        if (/\/login\b/.test(new URL(response.url || this.url).pathname)) {
            throw new Error('Log in to the website in the browser of the application to read it!');
        }
        if (response.status === 402) {
            throw new Error('This chapter needs a VIP subscription of the website!');
        }
        if (response.status === 429) {
            throw new Error('The website blocked the access for a minute, try again later!');
        }
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${response.url}" (status: ${response.status})`,
            );
        }
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.split('/').filter(Boolean)[0];
        const data = await (await this._fetchAPI(`obra/${slug}/`)).json();
        return new Manga(this, `/${slug}/`, data.titulo.trim());
    }

    async _getMangas() {
        const { obras } = await (await this._fetchAPI('obras/')).json();
        return obras.map((manga) => ({
            id: `/${manga.slug}/`,
            title: (manga.titulo || manga.title).trim(),
        }));
    }

    async _getChapters(manga) {
        const slug = manga.id.split('/').filter(Boolean)[0];
        const { caps } = await (await this._fetchAPI(`obra/${slug}/`)).json();
        return caps
            .sort((a, b) => b.num - a.num)
            .map((chapter) => ({
                id: `/${slug}/${chapter.slug}/`,
                title: `Capítulo ${chapter.num}`,
                language: '',
            }));
    }

    // the information of a chapter, with the token of the reader that comes with it (its payload: user `i`, chapter `c`)
    async _fetchChapterInfo(mangaSlug, chapterSlug) {
        const referer = new URL(`/${mangaSlug}/${chapterSlug}/`, this.url).href;
        const response = await this._fetchAPI(`484d2a13/${mangaSlug}/${chapterSlug}/`, referer);
        const token = response.headers.get('token');
        if (!token) {
            throw new Error('The website gave no token for the reader of the chapter!');
        }
        const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const reader = JSON.parse(bytesToUtf8(base64ToBytes(payload)));
        const user = String(reader.i);
        const data = new Uint8Array(await response.arrayBuffer());
        const info = JSON.parse(
            bytesToUtf8(await decryptCounter(data, chapterSlug + mangaSlug + user, 8)),
        );
        return { token, user, chapter: reader.c, info };
    }

    async _getPages(chapter) {
        const [mangaSlug, chapterSlug] = chapter.id.split('/').filter(Boolean);
        const {
            user,
            chapter: reader,
            info,
        } = await this._fetchChapterInfo(mangaSlug, chapterSlug);
        return Array.from({ length: info.files }, (_, index) =>
            this.createConnectorURI({
                obra: info.obra.id,
                chapter: reader,
                index,
                user,
                manga: mangaSlug,
                slug: chapterSlug,
            }),
        );
    }

    async _handleConnectorURI(payload) {
        const download = this.downloads.then(() => this._downloadPage(payload));
        this.downloads = download.catch(() => {});
        return this._decodePage(await download, payload);
    }

    /**
     * The encrypted page. The first page takes a token from a fresh chapter information and answers with the cookie
     * that the other pages need: they answer 403 without one, 404 when it lacks the chapter.
     */
    async _downloadPage(payload) {
        const referer = new URL(`/${payload.manga}/${payload.slug}/`, this.url).href;
        const fetchPage = async (index, token) => {
            const uri = new URL(`/download/${payload.obra}/${payload.chapter}/${index}/`, this.url);
            uri.searchParams.set('api', '2');
            const request = new Request(uri, { ...this.requestOptions, cache: 'no-store' });
            request.headers.set('x-referer', referer);
            if (token) {
                request.headers.set('token', token);
            }
            return fetch(request);
        };
        const fetchWithToken = async (index) =>
            fetchPage(index, (await this._fetchChapterInfo(payload.manga, payload.slug)).token);
        let response =
            payload.index === 0 ? await fetchWithToken(0) : await fetchPage(payload.index);
        if (payload.index !== 0 && (response.status === 403 || response.status === 404)) {
            await (await fetchWithToken(0)).arrayBuffer();
            response = await fetchPage(payload.index);
        }
        this._checkResponse(response);
        return new Uint8Array(await response.arrayBuffer());
    }

    // the tiles of the page (named by their number, `.s` an SVG around the image) drawn from top to bottom
    async _decodePage(data, payload) {
        const zip = await decryptCounter(
            data,
            '6514b4a8' + payload.obra + payload.slug + payload.user,
            16,
        );
        const entries = Object.entries(unzipSync(zip))
            .map(([name, bytes]) => ({ index: parseInt(name.split('.')[0], 10), name, bytes }))
            .filter((entry) => !Number.isNaN(entry.index))
            .sort((a, b) => a.index - b.index);
        if (entries.length === 0) {
            throw new Error('The page holds no image!');
        }
        const tiles = await Promise.all(
            entries.map(({ name, bytes }) =>
                createImageBitmap(new Blob([name.endsWith('.s') ? svgImage(bytes) : bytes])),
            ),
        );
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(...tiles.map((tile) => tile.width));
        canvas.height = tiles.reduce((height, tile) => height + tile.height, 0);
        const context = canvas.getContext('2d');
        let top = 0;
        for (const tile of tiles) {
            context.drawImage(tile, 0, top);
            top += tile.height;
            tile.close();
        }
        // JPEG: the pages run taller than WebP allows (16383 px)
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
        return this._blobToBuffer(blob);
    }
}

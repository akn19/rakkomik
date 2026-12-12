import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { bytesToHex } from '../engine/Crypto.mjs';

// the answers of the API that a new key may help with
const API_KEY_ERROR = /rate\s*limit|api\s*key\s*(?:invalid)?|encryption(?:\s*error)?/i;

// URL-safe Base64 (as the website encodes the keys and the encrypted pages) to bytes
function bytesFromBase64URL(text) {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/**
 * The websites of MangaHub (mangahub.io and its mirrors, see the subclasses): everything comes from the GraphQL API of
 * the website itself (/graphql), as the mangahub theme of Keiyoushi and HaruNeko read it. The API asks for a key in the
 * header `x-mhub-access` and the cookie `mhub_access`: any random one is taken, a key that wears out is replaced with
 * the one the website hands out on a page of a chapter, or else with a new random one. `this.path` names the source of
 * the website in the API (m01 for mangahub.io).
 */
export default class MangaHub extends Connector {
    constructor() {
        super();
        super.id = 'mangahub';
        super.label = 'MangaHub';
        this.tags = ['manga', 'english'];
        this.url = 'https://mangahub.io';
        this.cdnURL = 'https://imgx.mghcdn.com';

        this.path = 'm01';
        this.requestOptions.headers.set('Accept-Language', 'en-US,en;q=0.5');
        this.apiKey = '';
    }

    // nothing to prepare but a key for the API
    async _initializeConnector() {
        this.apiKey = this._randomKey();
    }

    _randomKey() {
        return bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
    }

    // a request to the website, with its address (this.url may be the one of a subclass) and the key of the API
    _request(uri, init = {}) {
        const request = new Request(uri, {
            ...this.requestOptions,
            ...init,
            headers: new Headers(this.requestOptions.headers),
        });
        request.headers.set('x-referer', this.url + '/');
        request.headers.set('x-cookie', 'mhub_access=' + this.apiKey);
        return request;
    }

    /**
     * The answer of the API to a query; with a new key and again when the key wore out.
     * @param {string} query
     * @param {string} [refreshPath] the page that hands out a new key (a chapter of the series)
     */
    async _fetchAPI(query, refreshPath) {
        if (!this.apiKey) {
            this.apiKey = this._randomKey();
        }
        for (let attempt = 0; ; attempt++) {
            const request = this._request(new URL('/graphql', this.url), {
                method: 'POST',
                body: JSON.stringify({ query }),
            });
            request.headers.set('content-type', 'application/json');
            request.headers.set('accept', 'application/json');
            request.headers.set('x-origin', this.url);
            request.headers.set('x-mhub-access', this.apiKey);
            const data = await this.fetchJSON(request);
            if (!data.errors) {
                return data.data;
            }
            const message = data.errors.map((error) => error.message).join('\n');
            if (attempt >= 2 || !API_KEY_ERROR.test(message)) {
                throw new Error(`${this.label} errors: ${message}`);
            }
            if (/rate\s*limit/i.test(message)) {
                await this.wait(2500);
            }
            // first the key from a page of the website, then a random one
            const key = this.apiKey;
            if (attempt === 0) {
                await this._renewApiKey(refreshPath);
            }
            if (this.apiKey === key) {
                this.apiKey = this._randomKey();
            }
        }
    }

    // the key that the website sets as cookie on the page of a chapter (asked to reload its key)
    async _renewApiKey(refreshPath) {
        try {
            const path =
                refreshPath ||
                `/chapter/martial-peak/chapter-${1000 + Math.floor(Math.random() * 2000)}`;
            const uri = new URL(path, this.url);
            uri.searchParams.set('reloadKey', '1');
            // a page of a licensed series leads to another domain, which would get the key
            const request = this._request(uri, { redirect: 'manual' });
            request.headers.set(
                'x-referer',
                new URL('/manga/' + path.split('/')[2], this.url).href,
            );
            await fetch(request);
            const [cookie] = await window.hakuneko.session.getCookies({
                url: this.url,
                name: 'mhub_access',
            });
            if (cookie && cookie.value) {
                this.apiKey = cookie.value;
            }
        } catch {
            // a random key instead
        }
    }

    // the text of a GraphQL string
    _quote(text) {
        return JSON.stringify(String(text));
    }

    async _getMangaFromURI(uri) {
        // a series (/manga/<slug>) or one of its chapters (/chapter/<slug>/chapter-<number>)
        const slug = uri.pathname.split('/')[2];
        const data = await this._fetchAPI(
            `{ manga(x: ${this.path}, slug: ${this._quote(slug)}) { title, slug } }`,
            `/manga/${slug}`,
        );
        return new Manga(this, data.manga.slug || slug, this._decodeEntities(data.manga.title));
    }

    async _getMangas() {
        const mangaList = [];
        for (let offset = 0, run = true; run; offset += 50) {
            const {
                search: { rows },
            } = await this._fetchAPI(
                `{ search(x: ${this.path}, q: "", genre: "all", mod: ALPHABET, limit: 50, offset: ${offset}) { rows { id, slug, title } } }`,
            );
            mangaList.push(
                ...rows.map((manga) => ({
                    id: manga.slug,
                    title: this._decodeEntities(manga.title),
                })),
            );
            run = rows.length > 0;
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const data = await this._fetchAPI(
            `{ manga(x: ${this.path}, slug: ${this._quote(manga.id)}) { chapters { number, title } } }`,
            `/manga/${manga.id}`,
        );
        return data.manga.chapters
            .map((chapter) => {
                const number = String(chapter.number);
                const title = (chapter.title || '').trim().replace(/\s+/g, ' ');
                return {
                    id: chapter.number,
                    title: title.includes(number)
                        ? title
                        : title
                          ? `Chapter ${number} - ${title}`
                          : `Chapter ${number}`,
                    language: '',
                };
            })
            .reverse();
    }

    async _getPages(chapter) {
        const {
            chapter: { pages },
        } = await this._fetchAPI(
            `{ chapter(x: ${this.path}, slug: ${this._quote(chapter.manga.id)}, number: ${parseFloat(chapter.id)}) { pages, mangaID, number } }`,
            `/chapter/${chapter.manga.id}/chapter-${chapter.id}`,
        );
        const data = JSON.parse(
            pages.startsWith('enc:v1') ? await this._decryptPages(pages) : pages,
        );
        // {"p":"<prefix>","i":["<image>",...]}, or a list (or object) of the images
        const images = data.i ? data.i.map((image) => (data.p || '') + image) : Object.values(data);
        return images.map((image) =>
            this.createConnectorURI(
                /^https?:\/\//.test(image) ? image : `${this.cdnURL}/${image.replace(/^\/+/, '')}`,
            ),
        );
    }

    // enc:v1:<key id>:<iv>:<tag>:<cipher text>, AES-GCM with a key of the website (/api/chapter-crypto)
    async _decryptPages(pages) {
        const request = this._request(new URL('/api/chapter-crypto', this.url));
        request.headers.set('accept', 'application/json');
        const params = await this.fetchJSON(request);
        const [, , keyId, iv, tag, cipher] = pages.split(':');
        const keyData =
            (params.keys && params.keys[keyId]) ||
            (!params.keyId || params.keyId === keyId ? params.key : undefined);
        if (!keyData) {
            throw new Error(`${this.label}: the key "${keyId}" of the pages is unknown!`);
        }
        const key = await crypto.subtle.importKey(
            'raw',
            bytesFromBase64URL(keyData),
            { name: 'AES-GCM' },
            false,
            ['decrypt'],
        );
        const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: bytesFromBase64URL(iv), tagLength: 128 },
            key,
            new Uint8Array([...bytesFromBase64URL(cipher), ...bytesFromBase64URL(tag)]),
        );
        return new TextDecoder().decode(plain);
    }

    // the titles of the API may hold HTML entities (&amp;, &#039;)
    _decodeEntities(text) {
        const element = document.createElement('textarea');
        element.innerHTML = text;
        return element.value.trim();
    }

    async _handleConnectorURI(payload) {
        // the images come from the CDN, without the key of the API
        const request = new Request(payload, this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        request.headers.set('x-sec-fetch-dest', 'image');
        request.headers.set('x-sec-fetch-mode', 'no-cors');
        const response = await fetch(request);
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }
}

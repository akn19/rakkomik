import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes, bytesToHex } from '../engine/Crypto.mjs';

// the errors of the API that a new key may solve (Keiyoushi, lib-multisrc/mangahub)
const KEY_ERROR = /rate\s*limit|api\s*key\s*(?:invalid)?|encryption(?:\s*error)?/i;

/**
 * A key of the API, as the website makes one: 16 random bytes in hex.
 * @returns {string}
 */
function randomKey() {
    return bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
}

/**
 * @param {string} text base64 with the alphabet of URLs, maybe without padding
 * @returns {Uint8Array}
 */
function base64UrlToBytes(text) {
    const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
    return base64ToBytes(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
}

/**
 * The mirrors of MangaHub (mangafox.fun, mangahere.onl, mangakakalot.fun, mangaonline.fun, mangareader.site), as the
 * theme mangahub of Keiyoushi reads them: the GraphQL API at /graphql of the mirror itself (no longer api.mghcdn.com,
 * which answers 403), with a key that goes as the cookie `mhub_access` and the header `x-mhub-access`. A random key is
 * accepted; when the API refuses it, a chapter page gives a new one (a cookie), else another random one is tried. The
 * pages of new chapters come encrypted (`enc:v1:...`, AES-GCM with the keys of /api/chapter-crypto).
 * The mirrors share this class (the connector MangaHub belongs to mangahub.io); `this.path` names the source of the API.
 */
export class MangaHubMirror extends Connector {
    constructor() {
        super();
        // the source of the API (mf01, mh01, ...)
        this.path = undefined;
        this.cdnURL = 'https://imgx.mghcdn.com';
        this.requestOptions.headers.set('accept-language', 'en-US,en;q=0.5');
        this._apiKey = randomKey();
    }

    async _getMangaFromURI(uri) {
        // the page of a manga (/manga/<slug>) or of one of its chapters (/chapter/<slug>/chapter-<number>)
        const [section, slug] = uri.pathname.split('/').filter(Boolean);
        if (!['manga', 'chapter'].includes(section) || !slug) {
            throw new Error(`${this.label}: no manga at ${uri.href}`);
        }
        const data = await this._fetchGraphQL(
            `{ manga(x: ${this.path}, slug: ${JSON.stringify(slug)}) { title } }`,
            `/manga/${slug}`,
        );
        return new Manga(this, slug, this._text(data.manga.title));
    }

    async _getMangas() {
        const mangaList = [];
        for (let offset = 0, run = true; run;) {
            const data = await this._fetchGraphQL(`{
                search(x: ${this.path}, q: "", genre: "all", mod: ALPHABET, limit: 50, offset: ${offset}) {
                    rows { slug, title }
                }
            }`);
            const rows = data.search.rows;
            mangaList.push(...rows.map((row) => ({ id: row.slug, title: this._text(row.title) })));
            offset += rows.length;
            run = rows.length > 0;
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const data = await this._fetchGraphQL(
            `{ manga(x: ${this.path}, slug: ${JSON.stringify(manga.id)}) { chapters { number, title } } }`,
            `/manga/${manga.id}`,
        );
        // the API names the first chapter first
        return data.manga.chapters.reverse().map((chapter) => {
            const title = (chapter.title || '').trim().replace(/\s+/g, ' ');
            return {
                id: chapter.number,
                title: title ? `Ch. ${chapter.number} - ${title}` : `Ch. ${chapter.number}`,
            };
        });
    }

    async _getPages(chapter) {
        const data = await this._fetchGraphQL(
            `{ chapter(x: ${this.path}, slug: ${JSON.stringify(chapter.manga.id)}, number: ${Number(chapter.id)}) { pages } }`,
            `/chapter/${chapter.manga.id}/chapter-${chapter.id}`,
        );
        let pages = data.chapter.pages;
        if (pages.startsWith('enc:v1')) {
            pages = await this._decryptPages(pages);
        }
        const json = JSON.parse(pages);
        const paths = Array.isArray(json.i)
            ? json.i.map((page) => (json.p || '') + page)
            : Object.values(json);
        // the image host checks that the request comes from the mirror
        this.requestOptions.headers.set('x-referer', this.url + '/');
        return paths.map((path) =>
            /^https?:\/\//.test(path) ? path : `${this.cdnURL}/${path.replace(/^\/+/, '')}`,
        );
    }

    /**
     * The JSON of the pages from their encrypted form: `enc:v1:<key id>:<iv>:<auth tag>:<cipher text>`, each in base64 of
     * URLs, AES-GCM with the key of that id from /api/chapter-crypto.
     * @param {string} pages
     * @returns {Promise<string>}
     */
    async _decryptPages(pages) {
        const request = new Request(new URL('/api/chapter-crypto', this.url), this.requestOptions);
        request.headers.set('accept', 'application/json');
        const params = await this.fetchJSON(request);
        const [, , keyId, iv, tag, cipher] = pages.split(':');
        const keyData =
            (params.keys && params.keys[keyId]) ||
            (!params.keyId || params.keyId === keyId ? params.key : undefined);
        if (!keyData) {
            throw new Error(`${this.label}: no key to decrypt the pages (${keyId})!`);
        }
        const key = await crypto.subtle.importKey(
            'raw',
            base64UrlToBytes(keyData),
            { name: 'AES-GCM' },
            false,
            ['decrypt'],
        );
        const data = new Uint8Array([...base64UrlToBytes(cipher), ...base64UrlToBytes(tag)]);
        const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: base64UrlToBytes(iv), tagLength: 128 },
            key,
            data,
        );
        return new TextDecoder().decode(plain);
    }

    /**
     * A query of the API. When it refuses the key, a new one is taken (from `refreshPath`, a page of the mirror that sets
     * one, else a random one) and the query is sent again, three times at most.
     * @param {string} query
     * @param {string} [refreshPath]
     */
    async _fetchGraphQL(query, refreshPath) {
        for (let attempt = 0; ; attempt++) {
            const request = new Request(new URL('/graphql', this.url), {
                ...this.requestOptions,
                method: 'POST',
                body: JSON.stringify({ query }),
            });
            request.headers.set('content-type', 'application/json');
            request.headers.set('accept', 'application/json');
            request.headers.set('x-origin', this.url);
            request.headers.set('x-referer', this.url + '/');
            request.headers.set('x-mhub-access', this._apiKey);
            request.headers.set('x-cookie', 'mhub_access=' + this._apiKey);
            const data = await this.fetchJSON(request);
            if (!data.errors) {
                return data.data;
            }
            const message = data.errors.map((error) => error.message).join('\n');
            if (attempt >= 2 || !KEY_ERROR.test(message)) {
                throw new Error(`${this.label} errors: ${message}`);
            }
            if (/rate\s*limit/i.test(message)) {
                await this.wait(2500);
            }
            // first a key from a page of the mirror, then a random one
            await this._renewApiKey(
                attempt === 0
                    ? refreshPath ||
                          `/chapter/martial-peak/chapter-${1000 + Math.floor(Math.random() * 2000)}`
                    : undefined,
            );
        }
    }

    /**
     * A new key: the one that a page of the mirror sets as cookie (asked for with `reloadKey=1` first), else a random one.
     * @param {string} [path] the page to ask (the manga or chapter of the query)
     */
    async _renewApiKey(path) {
        const oldKey = this._apiKey;
        const session = window.hakuneko && window.hakuneko.session;
        if (path && session) {
            const page = new URL(path, this.url);
            for (const reload of [true, false]) {
                try {
                    const uri = new URL(page);
                    if (reload) {
                        uri.searchParams.set('reloadKey', '1');
                    }
                    await session.removeCookie(this.url, 'mhub_access');
                    // the page itself sets the key; a licensed title redirects to another domain
                    const request = new Request(uri, {
                        ...this.requestOptions,
                        redirect: 'manual',
                    });
                    request.headers.set(
                        'x-referer',
                        new URL(`/manga/${page.pathname.split('/')[2]}`, this.url).href,
                    );
                    await fetch(request);
                    const [cookie] = await session.getCookies({
                        url: this.url,
                        name: 'mhub_access',
                    });
                    if (cookie && cookie.value && cookie.value !== oldKey) {
                        this._apiKey = cookie.value;
                        return;
                    }
                } catch (error) {
                    console.warn(`${this.label}: no key from ${page.href}`, error);
                }
            }
        }
        this._apiKey = randomKey();
    }

    /**
     * Titles come with HTML entities.
     * @param {string} text
     * @returns {string}
     */
    _text(text) {
        return new DOMParser()
            .parseFromString(text || '', 'text/html')
            .documentElement.textContent.trim();
    }
}

export default class MangaFoxFun extends MangaHubMirror {
    constructor() {
        super();
        super.id = 'mangafoxfun';
        super.label = 'MangaFoxFun';
        this.tags = ['manga', 'english'];
        this.url = 'https://mangafox.fun';

        this.path = 'mf01';
    }
}

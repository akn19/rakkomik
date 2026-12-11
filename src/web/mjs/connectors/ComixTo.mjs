import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';
import { inflateSync, strFromU8 } from 'fflate';

/*
 * Comix (comix.li, formerly comix.to) signs the requests of its API and encrypts the answers, with a key that its own
 * script `secure-*.js` holds. This follows the Comix extension of Keiyoushi (src/en/comix of keiyoushi/extensions-source,
 * 2026-12-10: SiteKey.kt, SiteKeys.kt, SecureKey.kt, Comix.kt): the key is read once from a hidden window of the website
 * (the object with `kid` and `material()`), a request gets the parameter `_` (an HMAC-SHA-256 of the canonical address,
 * whose inner and outer states are the first 64 bytes of the material), and an answer with `x-enc: 3` is unmasked with the
 * other 1024 bytes and inflated. Images may still be XOR encrypted and/or tile scrambled, announced by `X-Enc-*` /
 * `X-Scramble-*` headers.
 */

const SCRAMBLE_INITS = { '03632': 58414, '02900': 117532 };

const MATERIAL_SIZE = 1088;
const MASK_SIZE = 1024;
const SIGNED_PREFIX = 'z|';
const ENCRYPTED_BODY_VERSION = '3';
// the answers of the API that ask for a new key, or for the check of the website (a captcha)
const KEY_REFUSALS = ['key_retired', 'invalid_token'];
const CAPTCHA_REQUIRED = 'captcha_required';
const CHAPTER_PAGE_LIMIT = 100;
const MANGA_PAGE_LIMIT = 100;

// Finds the key in a page of the website (SecureKey.FIND_KEY of Keiyoushi), waiting for the module that defines it.
const FIND_KEY_SCRIPT = `
    new Promise((resolve, reject) => {
        const find = () => {
            for (const name of Object.getOwnPropertyNames(globalThis)) {
                let holder;
                try { holder = globalThis[name]; } catch (e) { continue; }
                if (!holder || typeof holder !== 'object') continue;
                const proto = Object.getPrototypeOf(holder);
                if (proto !== null && proto !== Object.prototype) continue;
                for (const key of Object.getOwnPropertyNames(holder)) {
                    let value;
                    try { value = holder[key]; } catch (e) { continue; }
                    if (!value || typeof value !== 'object' || typeof value.kid !== 'string' || typeof value.material !== 'function') continue;
                    const material = value.material();
                    if (material && material.length === ${MATERIAL_SIZE}) return { kid: value.kid, material: Array.from(material) };
                }
            }
            return null;
        };
        const started = Date.now();
        const look = () => {
            const key = find();
            if (key) {
                resolve(key);
            } else if (Date.now() - started > 20000) {
                reject(new Error('The key of the website was not found!'));
            } else {
                setTimeout(look, 250);
            }
        };
        look();
    })
`;

// The check of the website (its page /@waf/challenge: Cloudflare Turnstile, then /@waf/verify, which grants the cookie
// waf_pass). The page does the check itself in a window that is shown, so that the visitor can do what it asks; this only
// waits for the answer of /@waf/verify, and keeps the page from leaving so that the answer comes back.
const PASS_CHECK_SCRIPT = `
    new Promise((resolve) => {
        if (!location.pathname.startsWith('/@waf/')) {
            resolve(true);
            return;
        }
        const original = window.fetch.bind(window);
        window.fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : input.url;
            const response = await original(input, init);
            if (/\\/@waf\\/verify/.test(url)) {
                const answer = await response.clone().json().catch(() => null);
                if (answer && answer.success) {
                    resolve(true);
                    return new Promise(() => {});
                }
            }
            return response;
        };
    })
`;

// the round constants of SHA-256
const K = Int32Array.from([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotateRight = (value, bits) => (value >>> bits) | (value << (32 - bits));

function readInt(bytes, offset) {
    return (
        (bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]
    );
}

/**
 * The compression function of SHA-256 over one block of 64 bytes, from the given state (eight words), in place.
 */
export function compressBlock(state, block, offset = 0) {
    const w = new Int32Array(64);
    for (let i = 0; i < 16; i++) {
        w[i] = readInt(block, offset + i * 4);
    }
    for (let i = 16; i < 64; i++) {
        const s0 = rotateRight(w[i - 15], 7) ^ rotateRight(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotateRight(w[i - 2], 17) ^ rotateRight(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i++) {
        const s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
        const t1 = (h + s1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
        const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) | 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) | 0;
    }
    const words = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i++) {
        state[i] = (state[i] + words[i]) | 0;
    }
    return state;
}

// SHA-256 of a message that follows one block of 64 bytes which brought the state `iv` (the inner or outer key of an HMAC)
function compress(iv, message) {
    const blocks = Math.floor((message.length + 8) / 64) + 1;
    const padded = new Uint8Array(blocks * 64);
    padded.set(message);
    padded[message.length] = 0x80;
    let bits = (message.length + 64) * 8;
    for (let i = 0; i < 8; i++) {
        padded[padded.length - 1 - i] = bits % 256;
        bits = Math.floor(bits / 256);
    }
    const state = Int32Array.from(iv);
    for (let block = 0; block < blocks; block++) {
        compressBlock(state, padded, block * 64);
    }
    const digest = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
        digest[i] = state[i >> 2] >>> (24 - 8 * (i % 4));
    }
    return digest;
}

/**
 * The address as the website signs it: the path below /api/v1, the parameters (but `_`) by name, an array numbered.
 */
export function canonical(url) {
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const indexes = new Map();
    const params = [...url.searchParams.entries()]
        .filter(([name]) => name !== '_')
        .map(([name, value]) => {
            const base = name.split('[')[0];
            if (name.endsWith('[]')) {
                const index = indexes.get(base) || 0;
                indexes.set(base, index + 1);
                return { base, nested: '', index, text: `${base}[${index}]=${value}` };
            }
            return { base, nested: name.slice(base.length), index: 0, text: `${name}=${value}` };
        })
        .sort((one, other) =>
            one.base !== other.base
                ? one.base < other.base
                    ? -1
                    : 1
                : one.nested !== other.nested
                  ? one.nested < other.nested
                      ? -1
                      : 1
                  : one.index - other.index,
        );
    return params.length ? path + '?' + params.map((param) => param.text).join('&') : path;
}

function base64Url(bytes) {
    let text = '';
    for (const byte of bytes) {
        text += String.fromCharCode(byte);
    }
    return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The key of the website (SiteKey.kt of Keiyoushi): it signs the requests and decrypts the answers.
 */
export class SiteKey {
    constructor(id, material) {
        if (!material || material.length !== MATERIAL_SIZE) {
            throw new Error('The key of the website has an unknown size!');
        }
        const words = (from) =>
            Int32Array.from({ length: 8 }, (_, index) => readInt(material, from + index * 4));
        this.id = id;
        this.inner = words(0);
        this.outer = words(32);
        this.mask = material.slice(64, 64 + MASK_SIZE);
    }

    sign(url) {
        const message = new TextEncoder().encode(SIGNED_PREFIX + canonical(url));
        const digest = compress(this.outer, compress(this.inner, message));
        return this.id + '~' + base64Url(digest.subarray(0, 12));
    }

    decrypt(data) {
        if (data.length < 2) {
            throw new Error('The encrypted answer is too short!');
        }
        const rotation = ((data[0] << 8) | data[1]) % MASK_SIZE;
        const deflated = new Uint8Array(data.length - 2);
        for (let index = 0; index < deflated.length; index++) {
            deflated[index] = data[index + 2] ^ this.mask[(rotation + index) % MASK_SIZE];
        }
        return strFromU8(inflateSync(deflated));
    }
}

function hasImageSignature(bytes) {
    const webp =
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50;
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
    const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    return bytes.length >= 12 && (webp || jpeg || png);
}

function xorShift32(state) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state | 0;
}

function decryptWithXorShift32(encrypted, key, limit, highByte) {
    const bytes = new Uint8Array(encrypted);
    let state = key | 0;
    for (let index = 0; index < Math.min(bytes.length, limit); index++) {
        state = xorShift32(state);
        bytes[index] ^= highByte ? state >>> 24 : state & 0xff;
    }
    return bytes;
}

function decryptWithLCG(encrypted, key, limit) {
    const bytes = new Uint8Array(encrypted);
    for (let index = 0; index < Math.min(bytes.length, limit); index++) {
        key = (Math.imul(key, 1000005) + 1234567891) | 0;
        bytes[index] ^= key >>> 24;
    }
    return bytes;
}

/**
 * Decrypt the first `limit` bytes of an image; the algorithm is not always announced, so the
 * variants are tried until the result looks like an image.
 */
export function decryptImage(encrypted, key, limit) {
    const decryptions = [
        () => decryptWithXorShift32(encrypted, key | 1, limit, true),
        () => decryptWithXorShift32(encrypted, key, limit, true),
        () => decryptWithXorShift32(encrypted, key | 1, limit, false),
        () => decryptWithXorShift32(encrypted, key, limit, false),
        () => decryptWithLCG(encrypted, key | 1, limit),
        () => decryptWithLCG(encrypted, key, limit),
    ];
    for (const decrypt of decryptions) {
        const bytes = decrypt();
        if (hasImageSignature(bytes)) {
            return bytes;
        }
    }
    return undefined;
}

/**
 * Tile order of a scrambled image: `order[destination] = source` (a seeded Fisher-Yates shuffle, inversed).
 */
export function scrambleOrder(count, hash, seedModifier, algorithm) {
    const salt = (SCRAMBLE_INITS[hash] || 0) ^ seedModifier;
    const xorShift = algorithm === '3';
    let state = xorShift ? salt | 1 : salt;
    const indices = Array.from({ length: Math.max(1, count) }, (_, index) => index);
    for (let current = indices.length - 1; current > 0; current--) {
        if (xorShift) {
            state = xorShift32(state);
        } else {
            state = (Math.imul(state, 1664525) + 1013904223) | 0;
        }
        const random = (state >>> 0) % (current + 1);
        [indices[current], indices[random]] = [indices[random], indices[current]];
    }
    const inverse = new Array(count);
    indices.forEach((source, destination) => {
        inverse[source] = destination;
    });
    return inverse;
}

export default class ComixTo extends Connector {
    constructor() {
        super();
        // the id stays the one of comix.to: the stored list and the bookmarks keep their website
        super.id = 'comixto';
        super.label = 'Comix';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = { url: 'https://mycomix.info/', domains: /^https:\/\/comix\.[a-z]+$/ };
        this.tags = ['manga', 'manhwa', 'manhua', 'english'];
        this.config = {
            url: {
                label: 'URL',
                description: `This website changes its domain from time to time (comix.to became comix.li).\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: 'https://comix.li',
            },
        };
    }

    get url() {
        // an origin, without a slash at the end: canHandleURI compares it with the origin of a link
        return this.config.url.value.trim().replace(/\/+$/, '');
    }

    set url(value) {
        if (this.config && value) {
            this.config.url.value = value;
            Engine.Settings.save();
        }
    }

    canHandleURI(uri) {
        // the links of the earlier domain as well
        return uri.origin === this.url || /^https?:\/\/comix\.(to|li)$/.test(uri.origin);
    }

    /**
     * The key of the website, read once from a hidden window of its start page.
     */
    _siteKey() {
        if (!this._key) {
            this._key = Engine.Request.fetchUI(
                new Request(this.url + '/', this.requestOptions),
                FIND_KEY_SCRIPT,
                60000,
            )
                .then(({ kid, material }) => new SiteKey(kid, Uint8Array.from(material)))
                .catch((error) => {
                    this._key = undefined;
                    throw error;
                });
        }
        return this._key;
    }

    /**
     * Let the website check the visitor (a captcha), in a window that is shown: one check at a time.
     */
    _passSiteCheck() {
        if (!this._check) {
            this._check = Engine.Request.fetchUI(
                new Request(`${this.url}/@waf/challenge?return=%2F`, this.requestOptions),
                PASS_CHECK_SCRIPT,
                180000,
                false,
                { show: true },
            ).finally(() => {
                this._check = undefined;
            });
        }
        return this._check;
    }

    /**
     * Ask the API (below /api/v1) as the page `from` of the website would: signed, and decrypted when the answer is.
     */
    async _readApi(path, params, from) {
        for (let retried = false; ; retried = true) {
            const key = await this._siteKey();
            const uri = new URL(this.url + '/api/v1' + path);
            params.forEach(([name, value]) => uri.searchParams.append(name, value));
            uri.searchParams.append('_', key.sign(uri));
            const headers = new Headers({
                accept: 'application/json',
                'x-requested-with': 'XMLHttpRequest',
                'x-rt': '0',
                'x-referer': this.url + from,
                'x-sec-fetch-site': 'same-origin',
                'x-sec-fetch-mode': 'cors',
                'x-sec-fetch-dest': 'empty',
            });
            const response = await fetch(new Request(uri, { ...this.requestOptions, headers }));
            if (response.ok) {
                if (response.headers.get('x-enc') !== ENCRYPTED_BODY_VERSION) {
                    return response.json();
                }
                return JSON.parse(key.decrypt(new Uint8Array(await response.arrayBuffer())));
            }
            const refusal = /json/.test(response.headers.get('content-type') || '')
                ? await response.json().catch(() => null)
                : null;
            if (refusal && KEY_REFUSALS.includes(String(refusal.code)) && !retried) {
                // the website changed its key
                this._key = undefined;
                continue;
            }
            if (refusal && refusal.error === CAPTCHA_REQUIRED) {
                if (!retried) {
                    // the window of the check shows up: the website may ask the visitor to do something
                    await this._passSiteCheck();
                    continue;
                }
                throw new Error(
                    `The check of the website ${this.label} was not passed, try again.`,
                );
            }
            if (response.status === 502 && !retried) {
                await this.wait(5000);
                continue;
            }
            throw new Error(
                `Failed to receive content from "${uri.origin + uri.pathname}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
    }

    _mangaHash(manga) {
        return manga.id.split('/')[2].split('-')[0];
    }

    // the address of a manga or chapter as a path of the website (the API hands out paths, but an address is taken too)
    _pathOf(url) {
        return new URL(url, this.url).pathname;
    }

    async _getMangaFromURI(uri) {
        const id = '/' + uri.pathname.split('/').filter(Boolean).slice(0, 2).join('/');
        const request = new Request(new URL(id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'meta[property="og:title"]');
        return new Manga(this, id, data[0].content.trim());
    }

    async _getMangas() {
        const page = (number) =>
            this._readApi(
                '/manga',
                [
                    ['page', number],
                    ['limit', MANGA_PAGE_LIMIT],
                ],
                '/browse',
            ).then(({ result }) => result);
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.meta.lastPage), page, {
            concurrency: 2,
            perSecond: 2,
        });
        return [first, ...rest].flatMap(({ items }) =>
            items.map((item) => ({ id: this._pathOf(item.url), title: item.title })),
        );
    }

    async _getChapters(manga) {
        const hash = this._mangaHash(manga);
        const page = (number) =>
            this._readApi(
                `/manga/${hash}/chapters`,
                [
                    ['page', number],
                    ['limit', CHAPTER_PAGE_LIMIT],
                    ['order[number]', 'desc'],
                    ['v', 0],
                    ['w', 0],
                ],
                manga.id,
            ).then(({ result }) => result);
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.meta.lastPage), page, {
            concurrency: 2,
            perSecond: 2,
        });
        return [first, ...rest]
            .flatMap(({ items }) => items)
            .map(({ id, number, name, group, url }) => ({
                id: url ? this._pathOf(url) : `${manga.id}/${id}-chapter-${number}`,
                title:
                    number +
                    (name ? ` - ${name}` : '') +
                    (group && group.name ? ` [${group.name}]` : ''),
            }));
    }

    async _getPages(chapter) {
        const chapterId = chapter.id.match(/\/(\d+)-chapter-[^/]*$/)[1];
        const { result } = await this._readApi(
            `/chapters/${chapterId}`,
            [
                ['v', 0],
                ['w', 0],
            ],
            chapter.id,
        );
        const { items, alt = [], alt2, alt_node: altNode } = result.pages;
        return items.map(({ url }, index) => {
            const link = new URL(url, this.url);
            // the same image on other hosts of the website (ChapterPages.altHosts of Keiyoushi)
            const label = link.hostname.split('.')[0];
            const domain = link.hostname.slice(label.length + 1);
            const domains = [
                ...new Set(
                    [domain, alt.length ? alt[index % alt.length] : null, alt2].filter(Boolean),
                ),
            ];
            const labels = [...new Set([label, altNode].filter(Boolean))];
            const alternatives = labels
                .flatMap((one) => domains.map((other) => `${one}.${other}`))
                .filter((host) => host !== link.hostname)
                .map((host, position) => {
                    const other = new URL(link.href);
                    other.hostname = host;
                    other.searchParams.set('r', String(position + 1));
                    return other.href;
                });
            return this.createConnectorURI({ url: link.href, alternatives });
        });
    }

    async _handleConnectorURI(payload) {
        // the image hosts (behind Cloudflare) block requests that carry a Referer or Origin: the connector sends none
        let response = null;
        let failure = null;
        for (const url of [payload.url, ...(payload.alternatives || [])]) {
            try {
                response = await fetch(new Request(url, this.requestOptions));
                if (response.ok) {
                    break;
                }
                failure = new Error(
                    `Failed to receive content from "${url}" (status: ${response.status}) - ${response.statusText}`,
                );
            } catch (error) {
                failure = error;
            }
            response = null;
        }
        if (!response) {
            throw failure;
        }
        let bytes = new Uint8Array(await response.arrayBuffer());

        const encryptionSeed = parseInt(response.headers.get('X-Enc-Seed'), 10);
        const encryptionLimit = parseInt(response.headers.get('X-Enc-Len'), 10);
        if (encryptionSeed && encryptionLimit) {
            const decrypted = decryptImage(bytes, encryptionSeed, encryptionLimit);
            if (!decrypted) {
                throw new Error('Failed to decrypt the image!');
            }
            bytes = decrypted;
        }

        const grid = response.headers.get('X-Scramble-Grid');
        const algorithm = response.headers.get('X-Scramble-Algo');
        if (!grid || !algorithm) {
            const data = await this._blobToBuffer(
                new Blob([bytes], { type: response.headers.get('Content-Type') || '' }),
            );
            this._applyRealMime(data);
            return data;
        }

        const [rows, columns] = grid.split('x').map((value) => parseInt(value, 10));
        const image = await createImageBitmap(new Blob([bytes]));
        const tileWidth = Math.floor(image.width / columns);
        const tileHeight = Math.floor(image.height / rows);
        const order = scrambleOrder(
            rows * columns,
            (response.headers.get('X-Scramble-Hash') || '').trim(),
            parseInt(response.headers.get('X-Scramble-Seed'), 10) || 0,
            algorithm,
        );
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        order.forEach((source, destination) => {
            context.drawImage(
                image,
                (source % columns) * tileWidth,
                Math.floor(source / columns) * tileHeight,
                tileWidth,
                tileHeight,
                (destination % columns) * tileWidth,
                Math.floor(destination / columns) * tileHeight,
                tileWidth,
                tileHeight,
            );
        });
        const blob = await new Promise((resolve) => {
            canvas.toBlob(
                resolve,
                Engine.Settings.recompressionFormat.value,
                parseFloat(Engine.Settings.recompressionQuality.value) / 100,
            );
        });
        return this._blobToBuffer(blob);
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { hexToBytes } from '../engine/Crypto.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * Kaguya ID: a Next.js site whose data comes from an API of its own (tsuki.kaguya.re): the list of the comics and a comic
 * with its chapters. The pages of a chapter come from the reader of the site only: it solves a proof of work, sends the
 * fingerprint of the device (and a Turnstile token when the site turns that on) and gets the manifest of the chapter;
 * any other request gets placeholder pages. So the page of the chapter is loaded in a window and the manifest is read
 * from the cache of the reader (React Query). The images come from the site (/api/reader/media) cut into tiles that are
 * put in another order; the key (the scramble seed) is encrypted with the ticket of the reader. Some chapters are for
 * premium members only and stay locked.
 */

// how long the reader is given, how long a check may stay before the window is shown, and how long the visitor then has
const READ_TIMEOUT = 60000;
const CHECK_GRACE = 5000;
const CHECK_TIMEOUT = 180000;
const POLL_INTERVAL = 500;
// the loading of the page, on top of the time of the script
const LOAD_MARGIN = 30000;

// ================================ Reader ================================

/**
 * What the reader of the page of a chapter has: the manifest that it got for the chapter (from the cache of React Query,
 * `['chapter-pages', <chapter>]`) with the ticket of the reader, the error of its request, or whether the page shows a
 * check (Turnstile).
 */
export const READER = String.raw`(function (chapterId) {
    const visible = (selector) =>
        [...document.querySelectorAll(selector)].some((widget) => (widget.parentElement || widget).getBoundingClientRect().height > 0);
    const check = visible('iframe[src*="challenges.cloudflare.com"], input[name="cf-turnstile-response"]');
    const key = Object.keys(document.body || {}).find((name) => name.startsWith('__reactFiber$'));
    if (!key) return { check };
    let root = document.body[key];
    while (root.return) root = root.return;
    let client = null;
    const fibers = [root];
    while (fibers.length && !client) {
        const fiber = fibers.pop();
        const props = fiber.memoizedProps;
        if (props && props.client && typeof props.client.getQueryData === 'function') client = props.client;
        if (fiber.sibling) fibers.push(fiber.sibling);
        if (fiber.child) fibers.push(fiber.child);
    }
    if (!client) return { check };
    const queryKey = ['chapter-pages', chapterId];
    const data = client.getQueryData(queryKey);
    if (!data) {
        const query = client.getQueryState(queryKey);
        if (query && query.status === 'error') {
            return { check, error: String((query.error && query.error.message) || query.error || 'error') };
        }
        return { check };
    }
    const ticket = /readerTicket\\?"\s*:\s*\\?"([^"\\]+)/.exec([...document.scripts].map((script) => script.textContent).join('\n'));
    const pages = Array.isArray(data) ? data : data.pages || [];
    return {
        locked: !Array.isArray(data) && !!data.locked,
        accessBanned: !Array.isArray(data) && !!data.accessBanned,
        banReason: (!Array.isArray(data) && data.banReason) || null,
        readerTicket: (!Array.isArray(data) && data.readerTicket) || (ticket ? ticket[1] : null),
        pages: pages.map((page) => ({
            id: String(page.id || ''),
            order: Number(page.order) || 0,
            token: String(page.token || ''),
            scrambleSeed: page.scrambleSeed || null,
        })),
    };
})`;

/**
 * The script of the window of a chapter: it reads the reader every half second until it has the manifest or the error of
 * its request. It gives up on a check that stays longer than `grace` (0: never, the window is shown), and on the whole
 * after `timeout`, with what it saw last (`timeout: true`).
 * @param {string} chapterId
 * @param {{ timeout: number, grace: number }} limits [ms]
 * @returns {string}
 */
export function readerScript(chapterId, { timeout, grace }) {
    return `new Promise((resolve) => {
        const read = ${READER};
        const started = Date.now();
        let checkSince = 0;
        const poll = () => {
            let state;
            try {
                state = read(${JSON.stringify(chapterId)});
            } catch (error) {
                state = { check: false };
            }
            if (state.pages || state.error) {
                resolve(state);
                return;
            }
            if (state.check) {
                checkSince = checkSince || Date.now();
                if (${grace} > 0 && Date.now() - checkSince >= ${grace}) {
                    resolve(state);
                    return;
                }
            } else {
                checkSince = 0;
            }
            if (Date.now() - started >= ${timeout}) {
                resolve({ ...state, timeout: true });
                return;
            }
            setTimeout(poll, ${POLL_INTERVAL});
        };
        poll();
    })`;
}

/**
 * A page that the site hands out instead of the chapter (to a request that is not one of its reader): its id is
 * `dummy_<n>` and its token names `dummy/honeypot.webp`.
 */
export function isPlaceholder(page) {
    if ((page.id || '').startsWith('dummy_')) {
        return true;
    }
    try {
        const payload = (page.token || '').split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
        return String(JSON.parse(atob(payload)).s || '').startsWith('dummy/');
    } catch {
        return false;
    }
}

/**
 * The scramble seed of a page as the reader decrypts it: hex "iv.ciphertext.tag", AES-GCM with the SHA-256 of
 * "<ticket>:<chapter>" as key. A seed in another form (a UUID, a plain text) is the seed itself.
 * @param {string} seed
 * @param {string} [ticket] the ticket of the reader
 * @param {string} chapterId
 * @returns {Promise<string>}
 */
export async function decryptSeed(seed, ticket, chapterId) {
    const parts = (seed || '').split('.');
    if (
        !ticket ||
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seed) ||
        parts.length !== 3 ||
        parts.some((part) => !part || !/^[0-9a-fA-F]+$/.test(part) || part.length % 2 !== 0)
    ) {
        return seed;
    }
    const [iv, ciphertext, tag] = parts.map(hexToBytes);
    const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(`${ticket}:${chapterId}`),
    );
    const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [
        'decrypt',
    ]);
    const sealed = new Uint8Array(ciphertext.length + tag.length);
    sealed.set(ciphertext, 0);
    sealed.set(tag, ciphertext.length);
    return new TextDecoder().decode(
        await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed),
    );
}

// ================================ Tiles ================================

const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

// the tiles of the grid; whatever is left at the right and at the bottom stays where it is
function tilesOf(width, height, cols, rows) {
    return {
        cols,
        rows,
        tileWidth: Math.max(1, Math.trunc(width / cols)),
        tileHeight: Math.max(1, Math.trunc(height / rows)),
    };
}

function copyRemainders(source, target, width, height, { cols, rows, tileWidth, tileHeight }) {
    const coveredWidth = cols * tileWidth;
    const coveredHeight = rows * tileHeight;
    if (width > coveredWidth) {
        for (let y = 0; y < coveredHeight; y++) {
            const start = (y * width + coveredWidth) * 4;
            target.set(source.subarray(start, (y + 1) * width * 4), start);
        }
    }
    if (height > coveredHeight) {
        const start = coveredHeight * width * 4;
        target.set(source.subarray(start, height * width * 4), start);
    }
}

// the first version: a grid of tiles of about 175 x 250 pixels, shuffled with mulberry32
function descrambleV1(source, target, width, height, seed) {
    const grid = tilesOf(
        width,
        height,
        clamp(Math.trunc(width / 175), 2, width),
        clamp(Math.trunc(height / 250), 4, height),
    );
    let hash = 0;
    for (const byte of new TextEncoder().encode(seed)) {
        hash = (byte + Math.imul(hash, 31)) | 0;
    }
    let state = hash === 0 ? 123456789 : Math.abs(hash) | 0;
    const order = Array.from({ length: grid.cols * grid.rows }, (_, index) => index);
    for (let i = order.length - 1; i > 0; i--) {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state | 1, state ^ (state >>> 15));
        t = t ^ (Math.imul(t | 61, t ^ (t >>> 7)) + t);
        const j = Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    moveTiles(source, target, width, grid, order, () => 0);
    copyRemainders(source, target, width, height, grid);
}

// the second version ("v2:"): a grid that the seed chooses, shuffled with splitmix32, and tiles that may be mirrored
// (bit 0) or upside down (bit 1)
function descrambleV2(source, target, width, height, seed) {
    let hash = 0x811c9dc5 | 0;
    for (const byte of new TextEncoder().encode(seed)) {
        hash = Math.imul(hash ^ byte, 16777619);
    }
    let state = hash === 0 ? 0x9e3779b9 | 0 : hash;
    const next = () => {
        state = (state + 0x9e3779b9) | 0;
        let z = Math.imul(state ^ (state >>> 16), 0x85ebca6b);
        z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
        return (z ^ (z >>> 16)) >>> 0;
    };
    const tileWidth = (next() % 113) + 96;
    const tileHeight = (next() % 161) + 120;
    const grid = tilesOf(
        width,
        height,
        clamp(Math.trunc(width / tileWidth), 3, width),
        clamp(Math.trunc(height / tileHeight), 5, height),
    );
    const order = Array.from({ length: grid.cols * grid.rows }, (_, index) => index);
    for (let i = order.length - 1; i > 0; i--) {
        const j = next() % (i + 1);
        [order[i], order[j]] = [order[j], order[i]];
    }
    const flips = order.map(() => next() & 3);
    moveTiles(source, target, width, grid, order, (to) => flips[to]);
    copyRemainders(source, target, width, height, grid);
}

// the tile at place `order[to]` of the source goes to place `to`
function moveTiles(source, target, width, { cols, tileWidth, tileHeight }, order, flipOf) {
    order.forEach((from, to) => {
        const flip = flipOf(to);
        const sx = (from % cols) * tileWidth;
        const sy = Math.trunc(from / cols) * tileHeight;
        const dx = (to % cols) * tileWidth;
        const dy = Math.trunc(to / cols) * tileHeight;
        for (let y = 0; y < tileHeight; y++) {
            const s = ((sy + (flip & 2 ? tileHeight - 1 - y : y)) * width + sx) * 4;
            const d = ((dy + y) * width + dx) * 4;
            if (flip & 1) {
                for (let x = 0; x < tileWidth; x++) {
                    const pixel = s + (tileWidth - 1 - x) * 4;
                    target.set(source.subarray(pixel, pixel + 4), d + x * 4);
                }
            } else {
                target.set(source.subarray(s, s + tileWidth * 4), d);
            }
        }
    });
}

/**
 * The pixels (RGBA) of a scrambled page put in their place, as the reader of the site does (its WebAssembly
 * `descrambleBuffer`): the second version for a seed that starts with "v2:", the first for any other.
 * @param {Uint8ClampedArray} pixels
 * @param {number} width
 * @param {number} height
 * @param {string} seed the decrypted seed
 * @returns {Uint8ClampedArray}
 */
export function descramble(pixels, width, height, seed) {
    const target = new Uint8ClampedArray(pixels.length);
    const second = new TextEncoder().encode(seed).length > 3 && seed.startsWith('v2:');
    (second ? descrambleV2 : descrambleV1)(pixels, target, width, height, seed);
    return target;
}

/**
 * A scrambled page put together again, as a WebP.
 * @param {Blob} image
 * @param {string} seed the decrypted seed
 * @returns {Promise<Blob>}
 */
async function unscramble(image, seed) {
    const bitmap = await createImageBitmap(image);
    const { width, height } = bitmap;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, width, height).data;
    context.putImageData(
        new ImageData(descramble(pixels, width, height, seed), width, height),
        0,
        0,
    );
    return canvas.convertToBlob({ type: 'image/webp', quality: 1 });
}

export default class Kaguya extends Connector {
    constructor() {
        super();
        super.id = 'kaguya';
        super.label = 'Kaguya';
        this.tags = ['manga', 'webtoon', 'hentai', 'indonesian', 'scanlation'];
        this.api = 'https://tsuki.kaguya.re/api/v1';
        // the chapters are read one after the other: one window of the site at a time
        this._turn = Promise.resolve();
        this.config = {
            url: {
                label: 'URL',
                description: `This website changes its domain regularly.\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: 'https://01.kaguya.re',
            },
        };

        // the API and the images want the website as origin and referrer, which follows the setting
        Engine.Settings.addEventListener('loaded', this._applyURL.bind(this));
        Engine.Settings.addEventListener('saved', this._applyURL.bind(this));
        this._applyURL();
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
        // the links of the earlier domains (02.kaguya.pro, ...) as well
        return uri.origin === this.url || /^https?:\/\/\d+\.kaguya\.(re|pro)$/.test(uri.origin);
    }

    _applyURL() {
        this.requestOptions.headers.set('x-referer', this.url + '/');
        this.requestOptions.headers.set('x-origin', this.url);
    }

    // the site needs no cookie of its pages
    async _initializeConnector() {}

    _apiRequest(path) {
        return new Request(new URL(path, this.api + '/'), this.requestOptions);
    }

    /**
     * The list: the first page names the number of pages (100 comics a page), the others are asked for four at a time.
     */
    async _getMangas() {
        const page = (number) =>
            this.fetchJSON(this._apiRequest(`comics?limit=100&page=${number}&sort=az`));
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.data.meta.totalPages || 1), page, {
            concurrency: 4,
            perSecond: 4,
            wait: this.wait.bind(this),
        });
        return [first, ...rest].flatMap(({ data }) =>
            data.data.map(({ slug, title, updatedAt }) => ({
                id: slug,
                title: title.trim(),
                // the order of the list by the last update
                updated: Date.parse(updatedAt) || undefined,
            })),
        );
    }

    async _getChapters(manga) {
        const { data } = await this.fetchJSON(
            this._apiRequest(`comics/${encodeURIComponent(manga.id)}`),
        );
        return data.chapters.map(({ id, number, title, isLocked }) => ({
            id,
            title: [
                `Chapter ${number}`,
                title ? `- ${title.trim()}` : '',
                isLocked ? '[Premium]' : '',
            ]
                .filter(Boolean)
                .join(' '),
            language: '',
        }));
    }

    /**
     * One chapter after the other: one window of the site at a time.
     */
    _inTurn(work) {
        const result = this._turn.then(work);
        this._turn = result.catch(() => undefined);
        return result;
    }

    async _reader(request, script, timeout, shown) {
        try {
            return await Engine.Request.fetchUI(
                request,
                script,
                timeout + LOAD_MARGIN,
                shown,
                shown ? { show: true } : undefined,
            );
        } catch (error) {
            if (/was closed before/.test(String(error))) {
                throw new Error('The window of Kaguya was closed before the chapter was read.');
            }
            throw error;
        }
    }

    /**
     * What the reader of the page of a chapter got: first in a hidden window, and when a check of the site stays, again in
     * a window that is shown (the check does not finish in a hidden one, and the visitor may have to do it).
     */
    async _readChapter(chapterUrl, chapterId) {
        const request = new Request(chapterUrl, this.requestOptions);
        const state = await this._reader(
            request,
            readerScript(chapterId, { timeout: READ_TIMEOUT, grace: CHECK_GRACE }),
            READ_TIMEOUT,
            false,
        );
        if (!state || !state.check || state.pages) {
            return state || {};
        }
        return (
            (await this._reader(
                request,
                readerScript(chapterId, { timeout: CHECK_TIMEOUT, grace: 0 }),
                CHECK_TIMEOUT,
                true,
            )) || {}
        );
    }

    async _getPages(chapter) {
        const chapterUrl = `${this.url}/comic/${chapter.manga.id}/chapter/${chapter.id}`;
        const state = await this._inTurn(() => this._readChapter(chapterUrl, chapter.id));
        if (state.accessBanned) {
            throw new Error(
                `Kaguya suspended the access of this IP address or device: ${state.banReason || 'no reason given'}`,
            );
        }
        if (state.locked) {
            throw new Error(`"${chapter.title}" is for the premium members of Kaguya only.`);
        }
        if (state.error) {
            throw new Error(`Failed to receive the pages of "${chapter.title}": ${state.error}`);
        }
        if (!state.pages) {
            throw new Error(
                state.check
                    ? 'The check of Kaguya was not done in time: do it in the window of Kaguya that opens, then download the chapter again.'
                    : `The reader of Kaguya did not load "${chapter.title}": open it on the website to see why.`,
            );
        }
        const pages = [...state.pages].sort((a, b) => a.order - b.order);
        if (pages.some(isPlaceholder)) {
            throw new Error(
                `Kaguya handed out placeholder pages instead of "${chapter.title}": open the chapter once on the website, then download it again.`,
            );
        }
        return Promise.all(
            pages.map(async ({ token, scrambleSeed }) => {
                const payload = {
                    // the reader asks for the images on the site, which hands them on
                    url: `${this.url}/api/reader/media?token=${encodeURIComponent(token)}`,
                    referer: chapterUrl,
                };
                if (scrambleSeed) {
                    payload.seed = await decryptSeed(scrambleSeed, state.readerTicket, chapter.id);
                }
                return this.createConnectorURI(payload);
            }),
        );
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', payload.referer);
        // as the image of the reader: the firewall of the site refuses any other kind of request for an image
        request.headers.set('x-sec-fetch-site', 'same-origin');
        request.headers.set('x-sec-fetch-dest', 'image');
        request.headers.set('x-sec-fetch-mode', 'cors');
        request.headers.set(
            'accept',
            'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        );
        const response = await fetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${payload.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const image = await response.blob();
        return this._blobToBuffer(payload.seed ? await unscramble(image, payload.seed) : image);
    }

    async _getMangaFromURI(uri) {
        // the page of a comic (/comic/<slug>) or of one of its chapters (/comic/<slug>/chapter/<id>)
        const [, kind, slug] = uri.pathname.split('/');
        if (kind !== 'comic' || !slug) {
            throw new Error(`This is no link of a comic of Kaguya: ${uri.href}`);
        }
        const { data } = await this.fetchJSON(
            this._apiRequest(`comics/${encodeURIComponent(slug)}`),
        );
        return new Manga(this, data.slug, data.title.trim());
    }
}

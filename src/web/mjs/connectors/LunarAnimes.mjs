import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes } from '../engine/Crypto.mjs';

/*
 * Lunar (https://lunarx.to) hands out the images of a chapter to its own reader only, and to an account that is logged in.
 * The page of the chapter is loaded in a window of the application, and the list of its images is read from the state of
 * the reader (React), as the extension of Keiyoushi (all/lunaranime: LunarAnime, lunar-reader.js) does. The page shows a
 * check of Cloudflare (Turnstile) that does not finish in a hidden window: when it stays, the page is loaded again in a
 * window that is shown, where it finishes, or where the visitor does it. Some images come with a veil: patches that cover
 * the banners burned into them, drawn over the image as the reader of the site does (VeilInterceptor).
 */

// the pages between the pages (advertisements)
const INTERSTITIAL_PATH = '/api/manga/pg/';
// the vault answers 503 while it prepares a file: the reader of the site asks again after 600 ms, 1200 ms, ...
const RETRY_STEP = 600;
const PAGE_RETRIES = 4;
const VEIL_RETRIES = 3;
// how long the reader is given, how long a check may stay before the window is shown, and how long the visitor then has
const READ_TIMEOUT = 60000;
const CHECK_GRACE = 5000;
const CHECK_TIMEOUT = 180000;
const POLL_INTERVAL = 500;
// the loading of the page, on top of the time of the script
const LOAD_MARGIN = 30000;

const LOGIN_MESSAGE =
    'Lunar gives its chapters to an account that is logged in: log in with the login button of Lunar Animes in the list of the websites (the page opens in RakKomik), then download the chapter again.';

// ================================ Reader ================================

/**
 * The script of keiyoushi (lunar-reader.js) that reads the state of the reader of the page, for a chapter: its images
 * (`{ pages: [{ url, veil }] }`), the price of a chapter that is unlocked with ad points (`{ price, balance }`), why the
 * site refuses it (`{ reason, message }`), or whether the page shows a check (`{ check, turnstile, area }`).
 */
export const READER = String.raw`(function (slug, chapter, lang) {
    const SKIP = new Set(['return', 'child', 'sibling', 'alternate', '_owner', 'stateNode', 'ref']);
    const MAX_DEPTH = 5;

    function isThisChapter(value, withSlug) {
        const fields = Object.values(value).map(String);
        return fields.includes(chapter) && fields.includes(lang) && (!withSlug || fields.includes(slug));
    }

    function isPageList(value) {
        if (!Array.isArray(value.images) || value.images.length === 0) return false;
        if (!value.images.every((image) => image && typeof image.url === 'string')) return false;
        if (value.images.every((image) => image.url.includes('/api/cdn/p/'))) return false;
        return isThisChapter(value, true);
    }

    function isPointsLock(value) {
        return typeof value.price === 'number' && 'balance' in value && isThisChapter(value, false);
    }

    function isDenial(value) {
        return typeof value.reason === 'string' && typeof value.message === 'string';
    }

    function find(root) {
        const found = {};
        const seen = new Map();

        function read(value, key) {
            try {
                return value[key];
            } catch {
                return undefined;
            }
        }

        function scan(value, depth) {
            if (!value || typeof value !== 'object' || depth > MAX_DEPTH || seen.get(value) <= depth) return;
            seen.set(value, depth);
            // the windows of other frames throw when they are touched
            let keys;
            try {
                if (value instanceof Node || value.$$typeof) return;
                if (!Array.isArray(value)) {
                    if (!found.pages && isPageList(value)) found.pages = value.images;
                    if (!found.lock && isPointsLock(value)) found.lock = value;
                    if (!found.denial && isDenial(value)) found.denial = value;
                }
                keys = Object.keys(value);
            } catch {
                return;
            }
            for (const key of keys) {
                if (!SKIP.has(key)) scan(read(value, key), depth + 1);
            }
        }

        const fibers = [root];
        while (fibers.length && !found.pages) {
            const fiber = fibers.pop();
            scan(fiber.memoizedProps, 0);
            for (let hook = fiber.memoizedState; hook && typeof hook === 'object' && 'next' in hook; hook = hook.next) {
                scan(hook.memoizedState, 0);
            }
            if (fiber.sibling) fibers.push(fiber.sibling);
            if (fiber.child) fibers.push(fiber.child);
        }
        return found;
    }

    const key = Object.keys(document.body).find((name) => name.startsWith('__reactFiber$'));
    if (!key) return { check: false };
    let root = document.body[key];
    while (root.return) root = root.return;

    const found = find(root);
    if (found.pages) {
        return { pages: found.pages.map((image) => ({ url: image.url, veil: typeof image.veil === 'string' ? image.veil : null })) };
    }
    if (found.lock) return { price: found.lock.price, balance: found.lock.balance };
    if (found.denial) return { reason: found.denial.reason, message: found.denial.message };

    const visible = (selector) =>
        [...document.querySelectorAll(selector)].some((widget) => (widget.parentElement || widget).getBoundingClientRect().height > 0);
    const puzzle = 'iframe[src*="hcaptcha"][src*="frame=challenge"]';
    const puzzleOpen = [...document.querySelectorAll(puzzle)].some((frame) => frame.getBoundingClientRect().height > 0);
    const turnstile = visible('input[name="cf-turnstile-response"]');
    return {
        check: turnstile || puzzleOpen || visible('textarea[name="h-captcha-response"], iframe[src*="hcaptcha"]'),
        turnstile,
        area: puzzleOpen ? puzzle : null,
    };
})`;

/**
 * The script of the window of a chapter: it reads the reader every half second until it has the images, a lock or a
 * refusal. It gives up on a check that stays longer than `grace` (0: never, the window is shown), and on the whole after
 * `timeout`, with what it saw last (`timeout: true`).
 * @param {string} slug
 * @param {string} chapter
 * @param {string} lang
 * @param {{ timeout: number, grace: number }} limits [ms]
 * @returns {string}
 */
export function readerScript(slug, chapter, lang, { timeout, grace }) {
    return `new Promise((resolve) => {
        const read = ${READER};
        const started = Date.now();
        let checkSince = 0;
        const poll = () => {
            let state;
            try {
                state = read(${JSON.stringify(slug)}, ${JSON.stringify(chapter)}, ${JSON.stringify(lang)});
            } catch (error) {
                state = { check: false };
            }
            if (state.pages || state.price != null || state.reason) {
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

// ================================= Veil =================================

const VEIL_NUMBER = (text) => {
    const value = Number(text);
    if (text === undefined || text === '' || !Number.isFinite(value)) {
        throw new Error('Failed to parse page veil!');
    }
    return value;
};

/**
 * The veil of a page is an SVG of the size of the page with patches: images (base64) at their place. It is made by the
 * server, so its attributes are read as they come.
 * @param {string} svg
 * @returns {{width: number, height: number, patches: {x: number, y: number, width: number, height: number, bytes: Uint8Array}[]}|null}
 */
export function parseVeil(svg) {
    const attributes = (tag) =>
        Object.fromEntries(
            [...tag.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)].map(([, name, value]) => [name, value]),
        );
    const root = /<svg\b[^>]*>/i.exec(svg);
    if (!root) {
        return null;
    }
    const size = attributes(root[0]);
    return {
        width: VEIL_NUMBER(size.width),
        height: VEIL_NUMBER(size.height),
        patches: [...svg.matchAll(/<image\b[^>]*>/gi)].map(([tag]) => {
            const patch = attributes(tag);
            const href = patch['xlink:href'] || patch.href || '';
            return {
                x: VEIL_NUMBER(patch.x),
                y: VEIL_NUMBER(patch.y),
                width: VEIL_NUMBER(patch.width),
                height: VEIL_NUMBER(patch.height),
                bytes: base64ToBytes(href.substring(href.indexOf('base64,') + 7)),
            };
        }),
    };
}

/**
 * The patches of a veil drawn over the banners burned into the page, scaled from the size of the veil to the size of the
 * image, as the reader of the site does. The result is a JPEG.
 * @param {Blob} image
 * @param {ReturnType<typeof parseVeil>} veil
 * @returns {Promise<Blob>}
 */
export async function drawVeil(image, veil) {
    const page = await createImageBitmap(image);
    const canvas = new OffscreenCanvas(page.width, page.height);
    const context = canvas.getContext('2d');
    context.drawImage(page, 0, 0);
    const scaleX = page.width / veil.width;
    const scaleY = page.height / veil.height;
    for (const patch of veil.patches) {
        const bitmap = await createImageBitmap(new Blob([patch.bytes]));
        context.drawImage(
            bitmap,
            patch.x * scaleX,
            patch.y * scaleY,
            patch.width * scaleX,
            patch.height * scaleY,
        );
    }
    return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
}

// ================================ Connector ================================

export default class LunarAnimes extends Connector {
    constructor() {
        super();
        super.id = 'lunaranimes';
        super.label = 'Lunar Animes';
        this.tags = ['manga', 'manhwa', 'manhua', 'multi-lingual', 'aggregator'];
        this.url = 'https://lunarx.to';
        this.apiUrl = 'https://api.lunarx.to';
        this.cdnUrl = 'https://vault.lunarx.to';
        this.links = {
            login: 'https://lunarx.to/login',
        };
        this.requestOptions.headers.set('x-referer', this.url + '/');

        // the chapters are read one after the other: one window of the site at a time
        this._turn = Promise.resolve();
        // keiyoushi: rateLimit(2) for the host of the API, rateLimit(4) for the CDN
        this._limits = {
            api: { perSecond: 2, starts: [], gate: Promise.resolve() },
            cdn: { perSecond: 4, starts: [], gate: Promise.resolve() },
        };
    }

    canHandleURI(uri) {
        return /https?:\/\/(lunarx\.to|lunaranime\.ru)\/manga\/[^/]+/.test(uri.href);
    }

    /**
     * The page of the site is not loaded in a window to get the connector going, as the other connectors do: the API needs
     * nothing from it, and with the list of blocked addresses of the window, the page takes it for a browser with a blocking
     * extension and closes it.
     */
    async _initializeConnector() {}

    // ============================== Requests ===============================

    /**
     * Two requests in a second to the API, four to the CDN.
     * @param {'api'|'cdn'} [host]
     */
    _throttle(host = 'api') {
        const limit = this._limits[host];
        const turn = limit.gate.then(async () => {
            const now = Date.now();
            limit.starts = limit.starts.filter((start) => now - start < 1000);
            if (limit.starts.length >= limit.perSecond) {
                await this.wait(1000 - (now - limit.starts[0]));
            }
            limit.starts.push(Date.now());
        });
        limit.gate = turn.catch(() => undefined);
        return turn;
    }

    /**
     * The limit that a request to `url` falls under, if any.
     * @param {string} url
     * @returns {'api'|'cdn'|undefined}
     */
    _limitOf(url) {
        const host = new URL(url).host;
        if (host === new URL(this.cdnUrl).host) {
            return 'cdn';
        }
        return host === new URL(this.apiUrl).host ? 'api' : undefined;
    }

    async _apiJSON(url) {
        await this._throttle('api');
        const response = await this._countedFetch(new Request(url, this.requestOptions));
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        return response.json();
    }

    // ============================== Mangas =================================

    async _getMangaFromURI(uri) {
        const segments = uri.pathname.split('/').filter(Boolean);
        const slug = segments[0] === 'manga' && segments[1] ? segments[1] : segments.pop();
        try {
            const { manga } = await this._apiJSON(`${this.apiUrl}/api/manga/title/${slug}`);
            return new Manga(this, slug, manga.title);
        } catch {
            return new Manga(this, slug, slug);
        }
    }

    async _getMangas() {
        const mangas = [];
        let page = 1;
        let totalPages = 1;
        do {
            const data = await this._apiJSON(
                `${this.apiUrl}/api/manga/search?page=${page}&limit=30&sort=relevance`,
            );
            mangas.push(...data.manga.map((entry) => ({ id: entry.slug, title: entry.title })));
            totalPages = data.total_pages || 1;
            page++;
        } while (page <= totalPages);
        return mangas;
    }

    // ============================== Chapters ===============================

    async _getChapters(manga) {
        const [passwordInfo, chapterList] = await Promise.all([
            this._apiJSON(`${this.apiUrl}/api/manga/password/info/${manga.id}`),
            this._apiJSON(`${this.apiUrl}/api/manga/${manga.id}`),
        ]);
        const hasSeriesPassword = !!passwordInfo.has_series_password;
        const chapterPasswords = passwordInfo.chapter_passwords || [];

        const chapters = chapterList.data.map((chapter) => {
            const language = chapter.language;
            const isLocked =
                hasSeriesPassword ||
                chapterPasswords.some(
                    (entry) =>
                        entry.chapter_number === chapter.chapter &&
                        (entry.language == null || entry.language === language),
                );

            const chapterName = chapter.chapter.replace(/\.00$/, '').replace(/\.0$/, '');
            const chapterNumber = `Chapter ${chapterName}`;
            const subject = chapter.chapter_title && chapter.chapter_title.trim();
            const lower = (subject || '').toLowerCase();
            let title;
            if (!subject) {
                title = chapterNumber;
            } else if (
                lower.includes(chapterNumber.toLowerCase()) ||
                lower.includes(`ch.${chapterName}`.toLowerCase()) ||
                lower.includes('volume') ||
                lower.includes('vol.')
            ) {
                title = subject;
            } else {
                title = `${chapterNumber}: ${subject}`;
            }

            return {
                id: JSON.stringify({
                    slug: manga.id,
                    chapter: chapter.chapter,
                    lang: language,
                    locked: isLocked,
                }),
                title: isLocked ? `🔒 ${title}` : title,
                language: language,
            };
        });
        return chapters.reverse();
    }

    // ================================ Pages ================================

    /**
     * One chapter after the other: one window of the site at a time.
     */
    _inTurn(work) {
        const result = this._turn.then(work);
        this._turn = result.catch(() => undefined);
        return result;
    }

    /**
     * The page of a chapter in a window, without the list of blocked addresses of the application: the page takes blocked
     * advertisements for a blocking extension and closes the window.
     */
    async _reader(request, script, timeout, shown) {
        try {
            return await Engine.Request.fetchUI(
                request,
                script,
                timeout + LOAD_MARGIN,
                shown,
                shown ? { blacklist: false, show: true } : { blacklist: false },
            );
        } catch (error) {
            if (/was closed before/.test(String(error))) {
                throw new Error(
                    'The window of Lunar was closed before the chapter was read. When the website closes it by itself, open the chapter once on the website (button "Open the website" of Lunar Animes) and try again.',
                );
            }
            throw error;
        }
    }

    /**
     * What the reader of the page of a chapter shows: first in a hidden window, and when a check of the site stays, again
     * in a window that is shown (the check does not finish in a hidden one, and the visitor may have to do it).
     */
    async _readChapter(chapterUrl, slug, number, language) {
        const request = new Request(chapterUrl, this.requestOptions);
        const state = await this._reader(
            request,
            readerScript(slug, number, language, { timeout: READ_TIMEOUT, grace: CHECK_GRACE }),
            READ_TIMEOUT,
            false,
        );
        if (!state || !state.check) {
            return state || {};
        }
        return (
            (await this._reader(
                request,
                readerScript(slug, number, language, { timeout: CHECK_TIMEOUT, grace: 0 }),
                CHECK_TIMEOUT,
                true,
            )) || {}
        );
    }

    async _getPages(chapter) {
        const { slug, chapter: number, lang: language, locked } = JSON.parse(chapter.id);
        if (locked) {
            throw new Error('Chapter is password-protected and cannot be downloaded.');
        }
        const chapterUrl = `${this.url}/manga/${slug}/${number}?lang=${encodeURIComponent(language)}`;
        const state = await this._inTurn(() =>
            this._readChapter(chapterUrl, slug, number, language),
        );

        if (state.price != null) {
            const balance = state.balance != null ? `, balance ${state.balance}` : '';
            throw new Error(
                `This chapter is unlocked with the ad points of Lunar (price ${state.price}${balance}): unlock it on the website (button "Open the website" of Lunar Animes), then download it again.`,
            );
        }
        if (state.reason) {
            throw new Error(
                /account/i.test(state.reason) ? LOGIN_MESSAGE : state.message || state.reason,
            );
        }
        if (!state.pages) {
            throw new Error(
                state.check
                    ? 'The check of Lunar was not done in time: do it in the window of Lunar that opens, then download the chapter again.'
                    : 'The chapter did not load on Lunar: open it on the website to see why.',
            );
        }

        const cdnHost = new URL(this.cdnUrl).host;
        return state.pages
            .map(({ url, veil }) => ({ url: new URL(url, this.url).href, veil }))
            .filter(({ url }) => !url.includes(INTERSTITIAL_PATH))
            .map(({ url, veil }) => {
                // the CDN wants the site as referrer, any other host the page of the chapter
                const referer = new URL(url).host === cdnHost ? this.url + '/' : chapterUrl;
                const payload = { url, referer };
                if (veil) {
                    // keiyoushi: relative to the image
                    payload.veil = new URL(veil, url).href;
                }
                return this.createConnectorURI(payload);
            });
    }

    /**
     * A file of the vault, asked again while it answers 503 (the reader of the site waits 600 ms, 1200 ms, ...).
     */
    async _fromVault(request, retries) {
        let response = await fetch(request.clone());
        for (let attempt = 0; attempt < retries && response.status === 503; attempt++) {
            await this.wait(RETRY_STEP * (attempt + 1));
            response = await fetch(request.clone());
        }
        return response;
    }

    async _handleConnectorURI(payload) {
        let veil = null;
        if (payload.veil) {
            const limit = this._limitOf(payload.veil);
            if (limit) {
                await this._throttle(limit);
            }
            const response = await this._fromVault(
                new Request(payload.veil, this.requestOptions),
                VEIL_RETRIES,
            );
            veil = response.ok ? parseVeil(await response.text()) : null;
        }
        const cdn = this._limitOf(payload.url) === 'cdn';
        if (cdn) {
            await this._throttle('cdn');
        }
        const request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', payload.referer);
        request.headers.set(
            'Accept',
            'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        );
        const response = await this._fromVault(request, cdn ? PAGE_RETRIES : 0);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${payload.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const image = await response.blob();
        return this._blobToBuffer(veil ? await drawVeil(image, veil) : image);
    }
}

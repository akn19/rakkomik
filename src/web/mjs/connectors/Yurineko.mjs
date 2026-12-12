import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';
import { base64ToBytes, bytesToUtf8, hexToBytes } from '../engine/Crypto.mjs';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/*
 * YuriNeko (yurinekoz.com), as the YuriNeko extension of Keiyoushi reads it (src/vi/yurineko of
 * keiyoushi/extensions-source, 2026-12): the mangas and chapters come from the public API (api.<host>, and
 * <host>/api/v1 for the chapters), the mangas are /manga/<uuid>, the chapters /manga/<uuid>/<chapter uuid>. The reader
 * pages are only served to a logged-in account (the `accessToken` cookie of the website, so log in on the website
 * first); their images either come from the CDN or from /api/img?d=<base64 of "<url>|<hex key>">, XOR-ed with the key.
 */
export default class Yurineko extends Connector {
    constructor() {
        super();
        super.id = 'yurineko';
        super.label = 'Yurineko';
        this.tags = ['manga', 'hentai', 'vietnamese'];
        this.url = 'https://yurinekoz.com';
        this.links = {
            login: 'https://yurinekoz.com/login',
        };
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    get api() {
        return 'https://api.' + new URL(this.url).host;
    }

    get cdn() {
        return 'https://cdn.' + new URL(this.url).host;
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:www\.)?yurinekoz?\.(?:com|site)$/.test(uri.origin);
    }

    async _json(uri) {
        const request = new Request(uri, this.requestOptions);
        request.headers.set('accept', 'application/json');
        return this.fetchJSON(request);
    }

    async _getMangaFromURI(uri) {
        let id = (uri.pathname.match(UUID) || [])[0];
        if (!id) {
            // a link without the uuid: the page links to its manga
            const links = await this.fetchDOM(
                new Request(uri, this.requestOptions),
                'a[href*="/manga/"]',
            );
            id = links
                .map((link) => (link.getAttribute('href').match(UUID) || [])[0])
                .find(Boolean);
        }
        const manga = await this._json(new URL('/mangas/' + id, this.api));
        return new Manga(this, '/manga/' + id, manga.title.trim());
    }

    async _getMangas() {
        const page = (number) =>
            this._json(new URL(`/mangas?page=${number}&limit=20&sort=latest`, this.api));
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.lastPage || 1), page, {
            concurrency: 3,
            perSecond: 3,
            wait: (ms) => this.wait(ms),
        });
        const seen = new Set();
        return [first, ...rest]
            .flatMap((answer) => answer.data || [])
            .filter((manga) => manga.type !== 'NOVEL')
            .map((manga) => ({ id: '/manga/' + manga.id, title: manga.title.trim() }))
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const mangaId = (manga.id.match(UUID) || [])[0];
        const page = (number) =>
            this._json(
                new URL(`/api/v1/chapters/${mangaId}?page=${number}&limit=50&sort=desc`, this.url),
            );
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.totalPages || first.lastPage || 1), page, {
            concurrency: 3,
            perSecond: 3,
            wait: (ms) => this.wait(ms),
        });
        const chapters = new Map();
        [first, ...rest]
            .flatMap((answer) => answer.data || [])
            .forEach((chapter) => chapters.has(chapter.id) || chapters.set(chapter.id, chapter));
        const order = (chapter) =>
            chapter.order ?? (parseFloat(chapter.chapterNumber) || Number.NEGATIVE_INFINITY);
        return [...chapters.values()]
            .sort((a, b) => order(b) - order(a))
            .map((chapter) => ({
                id: `/manga/${mangaId}/${chapter.id}`,
                title: this._chapterName(chapter),
            }));
    }

    _chapterName(chapter) {
        const title = (chapter.title || chapter.name || '').trim();
        if (title && /^(chap|chương|chapter)\s*\d/i.test(title)) {
            return title;
        }
        const number = chapter.chapterNumber;
        if (!number) {
            return title || 'Chương ?';
        }
        const name = /^(chương|chapter)/i.test(number) ? number : 'Chương ' + number;
        return title ? `${name}: ${title}` : name;
    }

    async _getPages(chapter) {
        const response = await fetch(
            new Request(new URL(chapter.id, this.url), this.requestOptions),
        );
        if (new URL(response.url || chapter.id, this.url).pathname === '/login') {
            throw new Error(this._loginRequired());
        }
        const html = await response.text();
        // the image addresses are in the data of the Next.js page (escaped inside of strings)
        const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
            .map((match) => match[1])
            .join('\n');
        let images = [...scripts.matchAll(/(?:\/api\/img\?[^"'\s]+|\/?chapters\/[^"'\\\s]+)/g)]
            .map((match) => this._normalizeImage(match[0]))
            .filter(Boolean);
        if (images.length === 0) {
            // otherwise the <img> of the reader, directly or through /_next/image?url=
            const dom = this.createDOM(html);
            images = [...dom.querySelectorAll('source[src]')]
                .map((element) => {
                    const src = element.getAttribute('src');
                    const direct = this._normalizeImage(src);
                    if (direct) {
                        return direct;
                    }
                    try {
                        return this._normalizeImage(new URL(src, this.url).searchParams.get('url'));
                    } catch {
                        return undefined;
                    }
                })
                .filter(Boolean);
        }
        images = [...new Set(images)];
        if (images.length === 0) {
            throw new Error(this._loginRequired());
        }
        return images.map((url) => this.createConnectorURI({ url, key: this._imageKey(url) }));
    }

    _loginRequired() {
        return `${this.label} shows the pages of a chapter only to an account: log in on the website (login) and try again.`;
    }

    // the text of the `d` parameter of /api/img: "<image address>|<hex key>"
    _decodeImageParameter(url) {
        try {
            const encoded = new URL(url, this.url).searchParams.get('d');
            if (!encoded) {
                return undefined;
            }
            const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
            return bytesToUtf8(base64ToBytes(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
        } catch {
            return undefined;
        }
    }

    _imageKey(url) {
        if (!url.includes('/api/img')) {
            return undefined;
        }
        const decoded = this._decodeImageParameter(url);
        const key = decoded && decoded.includes('|') ? decoded.split('|').slice(1).join('|') : '';
        return key.trim() || undefined;
    }

    _normalizeImage(value) {
        if (!value || !value.trim()) {
            return undefined;
        }
        const unescaped = value
            .replace(/\\+$/, '')
            .replace(/\\u0026/g, '&')
            .replace(/\\\//g, '/');
        let resolved = unescaped;
        if (unescaped.includes('/api/img')) {
            const decoded = this._decodeImageParameter(unescaped);
            const target = decoded && decoded.split('|')[0];
            if (target && /^(?:http|\/chapters\/|chapters\/)/.test(target)) {
                resolved = target;
            }
        }
        if (/^https?:\/\//.test(resolved)) {
            return /(?:^|\/)chapters\//.test(resolved) ? resolved : undefined;
        }
        if (/^\/?chapters\//.test(resolved)) {
            return this.cdn + '/' + resolved.replace(/^\//, '');
        }
        if (resolved.startsWith('/api/img')) {
            return this.url + resolved;
        }
        return undefined;
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        if (payload.key) {
            request.headers.set('x-ik', payload.key);
        }
        const response = await fetch(request);
        if (!payload.key || !new URL(payload.url).pathname.startsWith('/api/img')) {
            const data = await this._blobToBuffer(await response.blob());
            this._applyRealMime(data);
            return data;
        }
        // the image XOR-ed with the key, over and over
        const key = hexToBytes(payload.key);
        const bytes = new Uint8Array(await response.arrayBuffer());
        for (let index = 0; index < bytes.length; index++) {
            bytes[index] ^= key[index % key.length];
        }
        const data = {
            mimeType: response.headers.get('x-ct') || 'image/webp',
            data: bytes,
        };
        this._applyRealMime(data);
        return data;
    }
}

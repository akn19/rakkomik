import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';
import { base64ToBytes, bytesToUtf8 } from '../engine/Crypto.mjs';

/*
 * Astral Manga (astral-manga.fr), as the AstralManga extension of Keiyoushi reads it (src/fr/astralmanga of
 * keiyoushi/extensions-source, 2026-12). The website is made with Next.js: the library comes from its API (/api/mangas),
 * the chapters from the data of React Server Components of the page of a manga (asked for with the header `RSC: 1`), the
 * images from the same data in the page of a chapter. An image that the website keeps in its bucket ("s3:<key>") gets
 * a signed link from /api/s3/presign-get.
 */

// the rows of a stream of React Server Components: `<hex id>:<json>` or `<hex id>:T<hex length in bytes>,<text>`
function flightRows(stream) {
    const bytes = new TextEncoder().encode(stream);
    const decoder = new TextDecoder();
    const text = (start, end) => decoder.decode(bytes.subarray(start, end));
    const rows = new Map();
    let position = 0;
    while (position < bytes.length) {
        const colon = bytes.indexOf(0x3a, position);
        const newline = bytes.indexOf(0x0a, position);
        const id = colon < 0 ? '' : text(position, colon);
        if (!/^[0-9a-f]+$/i.test(id)) {
            if (newline < 0) {
                break;
            }
            position = newline + 1;
            continue;
        }
        if (bytes[colon + 1] === 0x54) {
            const comma = bytes.indexOf(0x2c, colon);
            const end = comma + 1 + parseInt(text(colon + 2, comma), 16);
            rows.set(id, text(comma + 1, end));
            position = end;
        } else {
            const end = bytes.indexOf(0x0a, colon) < 0 ? bytes.length : bytes.indexOf(0x0a, colon);
            try {
                rows.set(id, JSON.parse(text(colon + 1, end)));
            } catch {
                // imports (I[...]), hints (HL[...]) and the like are no data
            }
            position = end + 1;
        }
    }
    return rows;
}

// the value, with the references to other rows (`$<id>`, `$<id>:<key>`, `$L<id>`, `$@<id>`) replaced by these rows
function resolveFlight(value, rows, resolving = []) {
    if (typeof value === 'string') {
        if (value === '$undefined') {
            return null;
        }
        // an escaped "$", a date ($D), a big integer ($n)
        if (/^\$[$Dn]/.test(value)) {
            return value.slice(value[1] === '$' ? 1 : 2);
        }
        const reference = value.match(/^\$[L@]?([0-9a-f]+)((?::[^:]+)*)$/i);
        if (!reference || !rows.has(reference[1]) || resolving.includes(reference[1])) {
            return value;
        }
        let target = rows.get(reference[1]);
        for (const key of reference[2].split(':').slice(1)) {
            target = target === null || target === undefined ? undefined : target[key];
        }
        return resolveFlight(target, rows, [...resolving, reference[1]]);
    }
    if (Array.isArray(value)) {
        return value.map((item) => resolveFlight(item, rows, resolving));
    }
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, resolveFlight(item, rows, resolving)]),
        );
    }
    return value;
}

// the first object or array in the data of the stream for which `test` is true (depth first, as Keiyoushi extractNextJs)
function findInFlight(stream, test) {
    const rows = flightRows(stream);
    const find = (value) => {
        if (!value || typeof value !== 'object') {
            return undefined;
        }
        if (test(value)) {
            return value;
        }
        for (const child of Object.values(value)) {
            const found = find(child);
            if (found !== undefined) {
                return found;
            }
        }
        return undefined;
    };
    for (const row of rows.values()) {
        let value = row;
        if (typeof row === 'string') {
            try {
                value = JSON.parse(row);
            } catch {
                continue;
            }
        }
        const found = find(resolveFlight(value, rows));
        if (found !== undefined) {
            return found;
        }
    }
    return undefined;
}

// the stream that Next.js hands to a page in its scripts: `self.__next_f.push([1, "<text>"])`, `[3, "<base64>"]`
function flightOfScripts(scripts) {
    return scripts
        .map((script) => {
            const call = script.textContent.match(
                /self\.__next_f\.push\(\s*(\[[\s\S]*\])\s*\)\s*;?\s*$/,
            );
            try {
                const [type, data] = call ? JSON.parse(call[1]) : [];
                return type === 1 ? data : type === 3 ? bytesToUtf8(base64ToBytes(data)) : '';
            } catch {
                return '';
            }
        })
        .join('');
}

export default class AstralManga extends Connector {
    constructor() {
        super();
        super.id = 'astralmanga';
        super.label = 'Astral-manga';
        this.tags = ['manga', 'webtoons', 'french'];
        this.url = 'https://astral-manga.fr';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangas() {
        const page = (number) => {
            const uri = new URL('/api/mangas', this.url);
            uri.searchParams.set('page', number);
            uri.searchParams.set('pageSize', 100);
            uri.searchParams.set('sortBy', 'title');
            uri.searchParams.set('sortOrder', 'asc');
            return this.fetchJSON(new Request(uri, this.requestOptions));
        };
        const first = await page(1);
        // the size of a page is the one that the website gives, it may hand out fewer than asked for
        const last = Math.ceil(first.total / Math.max(1, first.mangas.length));
        const rest = await inParallel(pagesFrom(2, last), page, { wait: this.wait.bind(this) });
        const known = new Set();
        return [first, ...rest]
            .flatMap((data) => data.mangas)
            .filter((manga) => !known.has(manga.urlId) && known.add(manga.urlId))
            .map((manga) => ({ id: '/manga/' + manga.urlId, title: manga.title.trim() }));
    }

    // the data of React Server Components of a page of the website, and the address that it came from
    async _getFlight(path) {
        const uri = new URL(path, this.url);
        // the website caches the data of its pages
        uri.searchParams.set('_', Date.now());
        const request = new Request(uri, this.requestOptions);
        request.headers.set('rsc', '1');
        request.headers.set('cache-control', 'no-cache');
        const response = await fetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        return { stream: await response.text(), uri: new URL(response.url || uri.href) };
    }

    // the manga in the data of its page, which the website may have led to another address
    async _getMangaData(path) {
        const { stream, uri } = await this._getFlight(path);
        const urlId = uri.pathname.split('/')[2];
        const manga = findInFlight(
            stream,
            (value) => !Array.isArray(value) && value.urlId === urlId && 'title' in value,
        );
        if (!manga) {
            throw new Error(`The manga "${path}" was not found on ${this.label}!`);
        }
        return { manga, stream, urlId };
    }

    async _getMangaFromURI(uri) {
        const { manga, urlId } = await this._getMangaData(uri.pathname);
        return new Manga(this, '/manga/' + urlId, manga.title.trim());
    }

    async _getChapters(manga) {
        const { manga: data, stream, urlId } = await this._getMangaData(manga.id);
        const chapters =
            findInFlight(
                stream,
                (value) =>
                    Array.isArray(value) &&
                    value.some(
                        (chapter) =>
                            chapter &&
                            typeof chapter === 'object' &&
                            'orderId' in chapter &&
                            'publishDate' in chapter &&
                            chapter.mangaId === data.id,
                    ),
            ) || [];
        const known = new Set();
        return chapters
            .filter((chapter) => !known.has(chapter.id) && known.add(chapter.id))
            .map((chapter) => ({
                id: `/manga/${urlId}/chapter/${chapter.id}`,
                title: ['Chapitre', chapter.orderId, chapter.name || ''].join(' ').trim(),
            }));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const dom = await this.fetchDOM(request);
        const images = findInFlight(
            flightOfScripts([...dom.querySelectorAll('script:not([src])')]),
            (value) =>
                Array.isArray(value) &&
                value.length > 0 &&
                value[0] &&
                typeof value[0] === 'object' &&
                'link' in value[0] &&
                'orderId' in value[0],
        );
        if (images) {
            const links = [...images]
                .sort((a, b) => a.orderId - b.orderId)
                .map((image) => image.link);
            return inParallel(links, (link) => this._presign(link), {
                wait: this.wait.bind(this),
            });
        }
        // the images that the page shows itself
        return [...dom.querySelectorAll('source[alt^="Page "]')]
            .filter((image) => /^Page \d+/.test(image.getAttribute('alt')))
            .map((image) => this.getAbsolutePath(image, request.url));
    }

    // a signed link for an image in the bucket of the website ("s3:<key>")
    async _presign(link) {
        if (!link.startsWith('s3:')) {
            return link;
        }
        const uri = new URL('/api/s3/presign-get', this.url);
        uri.searchParams.set('key', link.slice(3));
        const { url } = await this.fetchJSON(new Request(uri, this.requestOptions));
        return url;
    }
}

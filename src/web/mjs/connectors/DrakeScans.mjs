import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes, bytesToUtf8, utf8ToBytes } from '../engine/Crypto.mjs';

// Drake Scans (drakecomic.net) runs the Next.js theme of the VineTheme multisrc of Keiyoushi: the list comes from the API
// of the website, a manga and a chapter from the data of their pages in the React Server Components format (`?_rsc`).
// The image of a page can be cut in fragments whose places are encrypted (AES-GCM, with a key of the chapter that the API
// gives): the fragments are put back together. Chapters bought with coins are left out.
const COMIC_TYPES = ['MANHWA', 'MANHUA', 'MANGA', 'WEBTOON'];

export default class DrakeScans extends Connector {
    constructor() {
        super();
        super.id = 'drakescans';
        super.label = 'DrakeScans';
        this.tags = ['webtoon', 'english'];
        this.url = 'https://drakecomic.net';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.split('/').filter(Boolean)[2];
        const details = await this._getDetails(slug, 1);
        return new Manga(this, '/series/comic/' + slug, details.series.title.trim());
    }

    async _getMangas() {
        const mangas = [];
        for (let page = 1, more = true; more; page++) {
            const uri = new URL('/api/series', this.url);
            uri.searchParams.set('sort', 'popular');
            uri.searchParams.set('contentMode', 'comics');
            uri.searchParams.set('page', page);
            uri.searchParams.set('limit', 100);
            const { data, meta } = await this.fetchJSON(new Request(uri, this.requestOptions));
            const series = (data || [])
                .filter((entry) => COMIC_TYPES.includes(entry.type))
                .map((entry) => ({
                    id: '/series/comic/' + (entry.urlSlug || entry.slug),
                    title: entry.title.trim(),
                }));
            mangas.push(...series);
            more = Boolean(meta && meta.hasMore) && (data || []).length > 0;
        }
        return mangas;
    }

    async _getChapters(manga) {
        const slug = manga.id.split('/').filter(Boolean)[2];
        const first = await this._getDetails(slug, 1);
        const pages = [first];
        for (let page = 2; page <= (first.totalPages || 1); page++) {
            pages.push(await this._getDetails(slug, page));
        }
        const seen = new Set();
        return pages
            .flatMap((details) => details.chapters || [])
            .filter((chapter) => !chapter.isLocked)
            .map((chapter) => {
                const number = String(Number(chapter.number));
                const title = (chapter.title || '').trim();
                return {
                    id: `/series/comic/${slug}/chapter/${number}`,
                    title: title && title !== number ? title : 'Chapter ' + number,
                    number: Number(chapter.number),
                };
            })
            .filter((chapter) => !seen.has(chapter.id) && seen.add(chapter.id))
            .sort((a, b) => b.number - a.number)
            .map(({ id, title }) => ({ id, title }));
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const data = await this._fetchFlight(
            uri.pathname + '?_rsc',
            (element) => element.chapter && Array.isArray(element.chapter.pages),
        );
        if (!data) {
            throw new Error(`The page of the chapter "${chapter.title}" has no images.`);
        }
        const pages = data.chapter.pages;
        if (!pages.some((page) => page.fragmentMap)) {
            return pages.map((page) => new URL(page.imageUrl, this.url).href);
        }
        // the key of the chapter, which the API gives its reader
        const request = new Request(
            new URL(`/api/fragments/${data.chapter.id}/key`, this.url),
            this.requestOptions,
        );
        request.headers.set('x-referer', uri.href);
        const { key } = await this.fetchJSON(request);
        const master = base64ToBytes(key);
        return Promise.all(
            pages.map(async (page) =>
                page.fragmentMap
                    ? this.createConnectorURI(await this._getLayout(page, master))
                    : new URL(page.imageUrl, this.url).href,
            ),
        );
    }

    /**
     * The places of the fragments of a page: decrypted with AES-GCM, whose key is the HMAC-SHA256 of the id of the page
     * with the key of the chapter (keiyoushi: toLayoutUrl).
     */
    async _getLayout(page, master) {
        const hmac = await crypto.subtle.importKey(
            'raw',
            master,
            { name: 'HMAC', hash: 'SHA-256' },
            false,
            ['sign'],
        );
        const secret = await crypto.subtle.sign('HMAC', hmac, utf8ToBytes(page.id));
        const aes = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['decrypt']);
        const plain = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: base64ToBytes(page.fragmentMapIv) },
            aes,
            base64ToBytes(page.fragmentMap),
        );
        const map = JSON.parse(bytesToUtf8(new Uint8Array(plain)));
        const urls = new Map(
            page.fragments.map((fragment) => [
                fragment.fragmentIndex,
                new URL(fragment.imageUrl, this.url).href,
            ]),
        );
        return {
            width: map.w,
            height: map.h,
            parts: map.fragments.map((part) => ({
                url: urls.get(part.idx),
                x: part.x,
                y: part.y,
                width: part.w,
                height: part.h,
            })),
        };
    }

    async _handleConnectorURI(payload) {
        const canvas = document.createElement('canvas');
        canvas.width = payload.width;
        canvas.height = payload.height;
        const context = canvas.getContext('2d');
        for (const part of payload.parts) {
            const response = await fetch(new Request(part.url, this.requestOptions));
            const bitmap = await createImageBitmap(await response.blob());
            // one pixel wider and taller: the layouts of the website leave gaps of 1 px between the parts
            context.drawImage(bitmap, part.x, part.y, part.width + 1, part.height + 1);
        }
        const blob = await new Promise((resolve) =>
            canvas.toBlob(
                resolve,
                Engine.Settings.recompressionFormat.value,
                parseFloat(Engine.Settings.recompressionQuality.value) / 100,
            ),
        );
        return this._blobToBuffer(blob);
    }

    // a page of the chapters of a comic, with its series (a novel of the same name has its own, which is skipped)
    async _getDetails(slug, page) {
        const path =
            `/series/comic/${slug}?sort=desc` + (page > 1 ? `&page=${page}` : '') + '&_rsc';
        const details = await this._fetchFlight(
            path,
            (element) =>
                element.series &&
                element.chapters &&
                !/NOVEL/i.test(String(element.series.type || '')),
        );
        if (!details) {
            throw new Error(`The page of "${slug}" has no chapters.`);
        }
        return details;
    }

    /**
     * The first value in the data of a page (React Server Components) that the predicate accepts. The data is asked as
     * the website asks it (the bare parameter `_rsc` and the header `rsc`); a page in HTML has the same data in its
     * scripts (`self.__next_f.push`).
     */
    async _fetchFlight(path, predicate) {
        const request = new Request(new URL(path, this.url), this.requestOptions);
        request.headers.set('rsc', '1');
        const response = await this._countedFetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${request.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const text = await response.text();
        const flight = new Flight(
            (response.headers.get('content-type') || '').includes('text/html')
                ? this._flightOfPage(text)
                : text,
        );
        return flight.find(predicate);
    }

    _flightOfPage(html) {
        const dom = this.createDOM(html);
        return [...dom.querySelectorAll('script:not([src])')]
            .map((script) => script.textContent.match(/self\.__next_f\.push\((\[[\s\S]*\])\)/))
            .filter(Boolean)
            .map((match) => {
                try {
                    const [type, data] = JSON.parse(match[1]);
                    return type === 1 && typeof data === 'string' ? data : '';
                } catch {
                    return '';
                }
            })
            .join('');
    }
}

/**
 * The rows of the data of React Server Components (`<id>:<json>` and `<id>:T<length>,<text>`), whose values refer to other
 * rows (`$<id>`, `$<id>:<path>`), as the NextJs helpers of Keiyoushi read them.
 */
class Flight {
    constructor(body) {
        this.models = new Map();
        this.texts = new Map();
        this.resolved = new Map();
        this.resolving = new Set();
        this._parse(body);
    }

    find(predicate) {
        const visited = new Set();
        const search = (value) => {
            if (!value || typeof value !== 'object' || visited.has(value)) {
                return undefined;
            }
            visited.add(value);
            try {
                if (predicate(value)) {
                    return value;
                }
            } catch {
                // a value that the predicate cannot read is not the one
            }
            for (const child of Object.values(value)) {
                const match = search(child);
                if (match) {
                    return match;
                }
            }
            return undefined;
        };
        for (const id of this.models.keys()) {
            const match = search(this._row(id));
            if (match) {
                return match;
            }
        }
        return undefined;
    }

    _parse(body) {
        let position = 0;
        while (position < body.length) {
            const colon = body.indexOf(':', position);
            if (colon < 0) {
                break;
            }
            const id = body.slice(position, colon);
            if (!/^[0-9a-fA-F]+$/.test(id)) {
                position++;
                continue;
            }
            position = colon + 1;
            if (body[position] === 'T') {
                // a text: its length counts the bytes of its UTF-8
                const comma = body.indexOf(',', position);
                if (comma < 0) {
                    break;
                }
                const length = parseInt(body.slice(position + 1, comma), 16);
                let end = comma + 1;
                for (let bytes = 0; end < body.length && bytes < length;) {
                    const code = body.codePointAt(end);
                    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
                    end += code < 0x10000 ? 1 : 2;
                }
                this.texts.set(id, body.slice(comma + 1, end));
                position = end;
            } else {
                const end = jsonEnd(body, position);
                try {
                    this.models.set(id, JSON.parse(body.slice(position, end)));
                } catch {
                    // not JSON: an import, a hint or an error of the row
                }
                position = end;
            }
        }
    }

    _row(id) {
        if (this.resolved.has(id)) {
            return this.resolved.get(id);
        }
        if (!this.models.has(id) || this.resolving.has(id)) {
            return undefined;
        }
        this.resolving.add(id);
        const value = this._value(this.models.get(id));
        this.resolving.delete(id);
        this.resolved.set(id, value);
        return value;
    }

    _reference(reference) {
        const [id, ...path] = reference.split(':');
        if (path.length === 0 && this.texts.has(id)) {
            return this.texts.get(id);
        }
        let value = this._row(id);
        for (const segment of path) {
            if (value === undefined || value === null) {
                return undefined;
            }
            // a React element is ["$", type, key, props]
            const element = Array.isArray(value) && value[0] === '$' && value.length >= 4;
            const index = element ? { type: 1, key: 2, props: 3 }[segment] : undefined;
            value = value[index !== undefined ? index : segment];
        }
        return value;
    }

    _value(value) {
        if (typeof value === 'string') {
            return this._string(value);
        }
        if (Array.isArray(value)) {
            return value.map((entry) => this._value(entry));
        }
        if (value && typeof value === 'object') {
            const result = {};
            for (const [key, entry] of Object.entries(value)) {
                result[key] = this._value(entry);
            }
            return result;
        }
        return value;
    }

    _string(text) {
        if (text.length < 2 || text[0] !== '$') {
            return text;
        }
        if (text === '$undefined') {
            return null;
        }
        const marker = text[1];
        if (marker === '$' || ['$Infinity', '$-Infinity', '$NaN', '$-0'].includes(text)) {
            return text.slice(1);
        }
        if (marker === 'D' || marker === 'n') {
            return text.slice(2);
        }
        const reference =
            marker === 'L' || marker === '@'
                ? text.slice(2)
                : /[0-9a-fA-F]/.test(marker)
                  ? text.slice(1)
                  : undefined;
        if (reference === undefined) {
            return text;
        }
        const value = this._reference(reference);
        return value === undefined ? text : value;
    }
}

// the end of the JSON value at `start` (a value at the top that is not an object or an array ends with a space)
function jsonEnd(body, start) {
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let index = start; index < body.length; index++) {
        const character = body[index];
        if (escape) {
            escape = false;
        } else if (character === '\\' && inString) {
            escape = true;
        } else if (character === '"') {
            inString = !inString;
        } else if (!inString) {
            if (character === '{' || character === '[') {
                depth++;
            } else if (character === '}' || character === ']') {
                if (--depth === 0) {
                    return index + 1;
                }
            } else if (depth === 0 && /\s/.test(character)) {
                return index;
            }
        }
    }
    return body.length;
}

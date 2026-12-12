import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes, bytesToUtf8 } from '../engine/Crypto.mjs';

/*
 * 8 MUSES XXX (8muses.xxx), as the EightMusesXxx extension of Keiyoushi reads it (src/en/eightmusesxxx of
 * keiyoushi/extensions-source, 2026-12). The website is made with Next.js: the library is in the data of React Server
 * Components of the pages /comics/page/<n> (`items`), a comic and its chapters, and the images of a chapter, are in the
 * data of their page asked for with the header `RSC: 1` (`comic`).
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

export default class EightMusesXXX extends Connector {
    constructor() {
        super();
        super.id = '8musesxxx';
        super.label = '8 MUSES XXX';
        this.tags = ['hentai', 'english'];
        this.url = 'https://8muses.xxx';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    // the comic of a page of the website (`/comics/<slug>` or `/comics/<slug>/<chapter>`), from its data
    async _getComic(path) {
        const uri = new URL(path, this.url);
        // without an empty `_rsc` parameter, the website leads the request to the same address with one
        uri.search = '?_rsc';
        const request = new Request(uri, this.requestOptions);
        request.headers.set('rsc', '1');
        const response = await fetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const page = findInFlight(
            await response.text(),
            (value) => !Array.isArray(value) && value.comic && typeof value.comic === 'object',
        );
        if (!page) {
            throw new Error(`The comic "${path}" was not found on ${this.label}!`);
        }
        return page.comic;
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.split('/')[2];
        const comic = await this._getComic(`/comics/${slug}`);
        return new Manga(this, `/comics/${comic.slug || slug}`, comic.name.trim());
    }

    async _getMangas() {
        const mangaList = [];
        const known = new Set();
        for (let page = 1, next = true; next; page++) {
            const uri = new URL(page > 1 ? `/comics/page/${page}` : '/comics', this.url);
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            const list = findInFlight(
                flightOfScripts([...dom.querySelectorAll('script:not([src])')]),
                (value) => !Array.isArray(value) && Array.isArray(value.items),
            );
            const comics = ((list && list.items) || []).filter(
                (comic) => comic && comic.slug && !known.has(comic.slug) && known.add(comic.slug),
            );
            mangaList.push(
                ...comics.map((comic) => ({
                    id: `/comics/${comic.slug}`,
                    title: comic.name.trim(),
                })),
            );
            next =
                comics.length > 0 &&
                !!dom.querySelector(
                    'nav.pagination a.pagination-direction[aria-disabled="false"]:last-child',
                );
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const comic = await this._getComic(manga.id);
        const slug = comic.slug || manga.id.split('/')[2];
        const chapters = [...(comic.chapters || [])].reverse().map((chapter) => ({
            id: `/comics/${slug}/${chapter.slug}`,
            title: chapter.name.trim(),
        }));
        // a comic without chapters is read as one
        return chapters.length > 0 ? chapters : [{ id: manga.id, title: manga.title }];
    }

    async _getPages(chapter) {
        const comic = await this._getComic(chapter.id);
        return (comic.pages || [])
            .filter((page) => page.label === 'page')
            .map((page) => page.image_url);
    }
}

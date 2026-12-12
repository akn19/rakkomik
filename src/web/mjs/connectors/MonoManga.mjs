import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// the host of the images that the website names without a host
const CDN = 'https://cdn.monomanga.com.tr/';

/**
 * The rows of the flight data of React in the answer of a Next.js page (`<hex id>:<value>`), by id: the JSON values,
 * and the text of the text rows (`<id>:T<hex length in bytes>,<text>`, which may span lines). Rows that are no JSON
 * (modules, hints, errors) are left out.
 * @param {string} body
 * @returns {Map<string, *>}
 */
function flightRows(body) {
    const rows = new Map();
    let position = 0;
    while (position < body.length) {
        const colon = body.indexOf(':', position);
        const newline = body.indexOf('\n', position);
        if (colon < 0) {
            break;
        }
        const id = body.slice(position, colon);
        if (!/^[0-9a-f]+$/i.test(id)) {
            if (newline < 0) {
                break;
            }
            position = newline + 1;
            continue;
        }
        if (body[colon + 1] === 'T') {
            const comma = body.indexOf(',', colon);
            const length = parseInt(body.slice(colon + 2, comma), 16);
            let end = comma + 1;
            for (let bytes = 0; end < body.length && bytes < length;) {
                const code = body.codePointAt(end);
                bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
                end += code > 0xffff ? 2 : 1;
            }
            rows.set(id, body.slice(comma + 1, end));
            position = end;
            continue;
        }
        const end = body.indexOf('\n', colon);
        const value = body.slice(colon + 1, end < 0 ? body.length : end);
        if (!/^[A-Z]/.test(value)) {
            try {
                rows.set(id, JSON.parse(value));
            } catch {
                // no JSON
            }
        }
        position = end < 0 ? body.length : end + 1;
    }
    return rows;
}

/**
 * The value with the references of React resolved (Keiyoushi: extractNextJs): `$<id>` (with `:<key>` steps into it),
 * the lazy `$L<id>`, the promise `$@<id>` and the map `$Q<id>` lead to rows, `$undefined` is null, `$$` an escaped `$`,
 * `$D` a date and `$n` a big number.
 */
function resolveFlight(value, rows, resolving = new Set()) {
    if (Array.isArray(value)) {
        return value.map((child) => resolveFlight(child, rows, resolving));
    }
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([key, child]) => [
                key,
                resolveFlight(child, rows, resolving),
            ]),
        );
    }
    if (typeof value !== 'string' || value.length < 2 || value[0] !== '$') {
        return value;
    }
    if (value === '$undefined') {
        return null;
    }
    const marker = value[1];
    if (marker === '$') {
        return value.slice(1);
    }
    if (marker === 'D' || marker === 'n') {
        return value.slice(2);
    }
    const [id, ...path] = value.slice(/[LQW@]/.test(marker) ? 2 : 1).split(':');
    if (!rows.has(id) || resolving.has(id)) {
        return value;
    }
    const guard = new Set(resolving).add(id);
    let target = rows.get(id);
    for (const step of path) {
        target = resolveFlight(target, rows, guard);
        // an element of React: ["$", type, key, props]
        const element = Array.isArray(target) && target[0] === '$';
        const index = element ? { type: 1, key: 2, props: 3 }[step] : undefined;
        target = target ? target[index !== undefined ? index : step] : undefined;
    }
    target = resolveFlight(target, rows, guard);
    return marker === 'Q' && Array.isArray(target) ? Object.fromEntries(target) : target;
}

// the first object in the value that the predicate accepts
function findInFlight(value, predicate) {
    if (!value || typeof value !== 'object') {
        return undefined;
    }
    if (!Array.isArray(value) && predicate(value)) {
        return value;
    }
    for (const child of Object.values(value)) {
        const found = findInFlight(child, predicate);
        if (found) {
            return found;
        }
    }
    return undefined;
}

/**
 * The website (a Next.js app) as the MonoManga extension of Keiyoushi reads it: the directory (/manga?page=<n>) lists
 * the series, the flight data of the page of a series holds its details and its first chapters (the API of the website
 * the rest), the flight data of a chapter its images.
 */
export default class MonoManga extends Connector {
    constructor() {
        super();
        super.id = 'monomanga';
        super.label = 'MonoManga';
        this.tags = ['webtoon', 'turkish', 'scanlation'];
        this.url = 'https://monomanga.com.tr';
        this.requestOptions.headers.set('x-referer', this.url);
    }

    // the first object in the flight data of the page at `path` that the predicate accepts
    async _fetchFlight(path, predicate) {
        const request = new Request(new URL(path, this.url), this.requestOptions);
        request.headers.set('rsc', '1');
        request.headers.set('accept', '*/*');
        const response = await this._countedFetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${request.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        let body = await response.text();
        // a whole page instead: its scripts push the same flight data in pieces
        if ((response.headers.get('content-type') || '').includes('text/html')) {
            body = [...body.matchAll(/self\.__next_f\.push\((\[[\s\S]*?\])\)\s*;?\s*<\/script>/g)]
                .map((match) => {
                    try {
                        const [type, text] = JSON.parse(match[1]);
                        return type === 1 ? text : '';
                    } catch {
                        return '';
                    }
                })
                .join('');
        }
        const rows = flightRows(body);
        for (const row of rows.values()) {
            const found = findInFlight(resolveFlight(row, rows), predicate);
            if (found) {
                return found;
            }
        }
        throw new Error(`The data of "${request.url}" was not found!`);
    }

    async _getMangaFromURI(uri) {
        // a series (/manga/<slug>) or one of its chapters (/manga/<slug>/<chapter>)
        const { manga } = await this._fetchFlight(
            uri.pathname.split('/').slice(0, 3).join('/'),
            (value) => 'manga' in value && 'initialChapters' in value,
        );
        return new Manga(this, `/manga/${manga.slug}`, manga.name.trim());
    }

    async _getMangas() {
        const mangas = [];
        for (let page = 1, more = true; more; page++) {
            const uri = new URL('/manga', this.url);
            uri.searchParams.set('page', page);
            uri.searchParams.set('sort', 'name_asc');
            const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
            const cards = [...body.querySelectorAll('article.manga-card')].filter(
                // the novels of the website
                (card) =>
                    ![...card.querySelectorAll('span')].some(
                        (span) => span.textContent.trim().toLowerCase() === 'novel',
                    ),
            );
            for (const card of cards) {
                const link = card.querySelector('a');
                const title = card.querySelector('h3');
                mangas.push({
                    id: this.getRootRelativeOrAbsoluteLink(link, uri.href),
                    title: (title ? title.textContent : link.title).trim(),
                });
            }
            more =
                cards.length > 0 &&
                !!body.querySelector(
                    'nav[aria-label="Sayfalama"] a[aria-label="Sonraki sayfa"]:not([disabled])',
                );
        }
        return mangas;
    }

    // the chapter as the website shows it: many only carry a story title ("Son Söz") without the number
    _toChapter(chapter, mangaSlug) {
        const number = chapter.chapterNumber;
        const title =
            number === null || number === undefined || /^bölüm/i.test(chapter.title)
                ? chapter.title
                : `Bölüm ${number}` + (chapter.title.trim() ? `: ${chapter.title}` : '');
        return { id: `/manga/${mangaSlug}/${chapter.slug}`, title: title.trim(), language: '' };
    }

    async _getChapters(manga) {
        const data = await this._fetchFlight(
            manga.id,
            (value) => 'manga' in value && 'initialChapters' in value,
        );
        const slug = data.manga.slug;
        const chapters = data.initialChapters.map((chapter) => this._toChapter(chapter, slug));
        if (!data.initialHasMore) {
            return chapters;
        }
        const known = new Set(chapters.map((chapter) => chapter.id));
        const add = (items) =>
            items
                .map((chapter) => this._toChapter(chapter, slug))
                .filter((chapter) => !known.has(chapter.id) && known.add(chapter.id))
                .forEach((chapter) => chapters.push(chapter));
        const api = (search) =>
            this.fetchJSON(
                new Request(
                    new URL(`/api/manga/${data.manga._id}/chapters?sort=desc&${search}`, this.url),
                    this.requestOptions,
                ),
            );
        const volumes = data.manga.volumes || [];
        if (volumes.length) {
            // the website groups the other chapters by volume, the last volume first keeps the order
            for (const volume of [...volumes].reverse()) {
                add(
                    (await api(`minChapter=${volume.startChapter}&maxChapter=${volume.endChapter}`))
                        .data || [],
                );
            }
        } else {
            for (let offset = chapters.length, more = true; more;) {
                const page = await api(`limit=100&offset=${offset}`);
                add(page.data || []);
                more = page.hasMore && (page.data || []).length > 0;
                offset = page.nextOffset || offset + (page.data || []).length;
            }
        }
        return chapters;
    }

    async _getPages(chapter) {
        const data = await this._fetchFlight(
            chapter.id,
            (value) =>
                value.chapter && typeof value.chapter === 'object' && 'content' in value.chapter,
        );
        return (data.chapter.content || []).map((image) =>
            /^https?:/.test(image) ? image : CDN + image.replace(/^\/+/, ''),
        );
    }
}

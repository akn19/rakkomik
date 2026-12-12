import Lezhin from './templates/Lezhin.mjs';
import Manga from '../engine/Manga.mjs';

// the lists of the website that together hold (almost) every series: the weekdays, the free ones and the ranking
const LISTS = [
    ...[
        'original',
        'new',
        'mon',
        'tue',
        'wed',
        'thu',
        'fri',
        'sat',
        'sun',
        'day_10',
        'completed',
    ].map((filter) => ({ path: 'weekday', params: { filter } })),
    { path: 'free', params: {} },
    {
        path: 'ranking',
        params: { rankType: 'realtime', filter: 'all', genres: '', limit: 100 },
        single: true,
    },
];
const PAGE_SIZE = 30;
// an episode that becomes free or opens within two hours is readable already (as the reader of the website decides)
const FREE_LEEWAY = 2 * 60 * 60 * 1000;
const IMAGE_URL = 'https://rcdn.lezhin.com/v2';

/**
 * The parts of the payload of React Server Components that Next.js streams into its page (`self.__next_f.push`): every
 * row of it by its hex id, JSON or text, as the utilities of Keiyoushi read them (extractNextJs).
 */
function flightRows(dom) {
    let stream = '';
    for (const script of dom.querySelectorAll('script')) {
        const match = script.textContent.match(
            /^\s*self\.__next_f\.push\(\s*(\[[\s\S]*\])\s*\)\s*;?\s*$/,
        );
        if (match) {
            try {
                const [type, content] = JSON.parse(match[1]);
                if (type === 1 && typeof content === 'string') {
                    stream += content;
                }
            } catch {
                // not a part of the payload
            }
        }
    }
    const rows = new Map();
    for (let position = 0; position < stream.length;) {
        const colon = stream.indexOf(':', position);
        if (colon < 0) {
            break;
        }
        const id = stream.slice(position, colon);
        if (!/^[0-9a-fA-F]+$/.test(id)) {
            position++;
            continue;
        }
        position = colon + 1;
        if (stream[position] === 'T') {
            // a text: T<length in UTF-8 bytes, hex>,<text>
            const comma = stream.indexOf(',', position);
            const length = parseInt(stream.slice(position + 1, comma), 16);
            let bytes = 0;
            const start = comma + 1;
            position = start;
            while (position < stream.length && bytes < length) {
                const code = stream.charCodeAt(position);
                bytes +=
                    code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code <= 0xdbff ? 4 : 3;
                position += code >= 0xd800 && code <= 0xdbff ? 2 : 1;
            }
            rows.set(id, { text: stream.slice(start, position) });
            continue;
        }
        // a JSON value, up to its closing bracket
        let depth = 0;
        let quoted = false;
        let escaped = false;
        const start = position;
        for (; position < stream.length; position++) {
            const character = stream[position];
            if (escaped) {
                escaped = false;
            } else if (character === '\\' && quoted) {
                escaped = true;
            } else if (character === '"') {
                quoted = !quoted;
            } else if (!quoted && (character === '{' || character === '[')) {
                depth++;
            } else if (!quoted && (character === '}' || character === ']')) {
                depth--;
                if (depth === 0) {
                    position++;
                    break;
                }
            } else if (!quoted && depth === 0 && /\s/.test(character)) {
                break;
            }
        }
        try {
            rows.set(id, { json: JSON.parse(stream.slice(start, position)) });
        } catch {
            // a row of another kind (modules, hints)
        }
    }
    return rows;
}

/**
 * The first object of the payload (rows in their order, depth first) that `predicate` accepts, with the references
 * (`$<id>`, `$L<id>`, `$@<id>`, `$<id>:<path>`) resolved.
 */
function flightFind(rows, predicate) {
    const resolved = new Map();
    const resolve = (value, resolving) => {
        if (typeof value === 'string' && value.length > 1 && value[0] === '$') {
            if (value === '$undefined') {
                return undefined;
            }
            if (value[1] === '$') {
                return value.slice(1);
            }
            if (value[1] === 'D' || value[1] === 'n') {
                return value.slice(2);
            }
            const [id, ...path] = value.slice(/^\$[L@]/.test(value) ? 2 : 1).split(':');
            const row = rows.get(id);
            if (!/^[0-9a-fA-F]+$/.test(id) || !row || resolving.has(id)) {
                return value;
            }
            if (row.text !== undefined && !path.length) {
                return row.text;
            }
            let target = resolved.has(id)
                ? resolved.get(id)
                : resolve(row.json, new Set([...resolving, id]));
            resolved.set(id, target);
            for (const segment of path) {
                if (
                    Array.isArray(target) &&
                    target[0] === '$' &&
                    ['type', 'key', 'props'].includes(segment)
                ) {
                    target = target[['type', 'key', 'props'].indexOf(segment) + 1];
                } else {
                    target = target === null || target === undefined ? undefined : target[segment];
                }
            }
            return target;
        }
        if (Array.isArray(value)) {
            return value.map((entry) => resolve(entry, resolving));
        }
        if (value && typeof value === 'object') {
            return Object.fromEntries(
                Object.entries(value).map(([key, entry]) => [key, resolve(entry, resolving)]),
            );
        }
        return value;
    };
    const search = (value) => {
        if (!value || typeof value !== 'object') {
            return undefined;
        }
        if (!Array.isArray(value) && predicate(value)) {
            return value;
        }
        for (const entry of Array.isArray(value) ? value : Object.values(value)) {
            const found = search(entry);
            if (found) {
                return found;
            }
        }
        return undefined;
    };
    for (const [id, row] of rows) {
        if (row.json !== undefined) {
            if (!resolved.has(id)) {
                resolved.set(id, resolve(row.json, new Set([id])));
            }
            const found = search(resolved.get(id));
            if (found) {
                return found;
            }
        }
    }
    return undefined;
}

/**
 * Lezhin (korean) moved to a website of Next.js: the series come from the lists of its API, the episodes and the pages
 * from the data of its pages, as the extension of Keiyoushi reads them. Paid episodes are left out; bought ones and adult
 * series need the login on the website (its cookies), which is not done by the connector.
 */
export default class LezhinKO extends Lezhin {
    constructor() {
        super();
        super.id = 'lezhin-ko';
        super.label = 'Lezhin (korean)';
        this.tags = ['webtoon', 'korean'];
        this.url = 'https://www.lezhin.com/ko';
        this.apiURL = 'https://www.lezhin.com';
        this.links = {
            login: this.url + '/login#email',
        };
        // the login and the image format of the template are the ones of the former website
        this.config = undefined;
        this.requestOptions.headers.set('x-cookie', 'x-lz-locale=ko_KR');
        this.requestOptions.headers.set('x-lz-locale', 'ko-KR');
        this.locale = 'ko-KR';
    }

    canHandleURI(uri) {
        return (
            /^(www\.)?lezhin\.com$/.test(uri.hostname) && /^\/ko\/comic\/[^/]+/.test(uri.pathname)
        );
    }

    // the API and the pages need no window
    async _initializeConnector() {}

    async _getMangaFromURI(uri) {
        const id = uri.pathname.match(/\/comic\/([^/]+)/)[1];
        const { content } = await this._getComic(id);
        return new Manga(this, id, content.display.title.trim());
    }

    async _getMangas() {
        const mangas = new Map();
        for (const list of LISTS) {
            for (let offset = 0, run = true; run;) {
                const uri = new URL(`/lz-api/v2/content-list/${list.path}`, this.apiURL);
                for (const [key, value] of Object.entries(list.params)) {
                    uri.searchParams.set(key, value);
                }
                if (!list.single) {
                    uri.searchParams.set('offset', offset);
                    uri.searchParams.set('limit', PAGE_SIZE);
                }
                const request = new Request(uri, this.requestOptions);
                request.headers.set('x-referer', this.url);
                const { data, hasNext } = await this.fetchJSON(request);
                for (const content of data || []) {
                    if (!mangas.has(content.alias)) {
                        mangas.set(content.alias, {
                            id: content.alias,
                            title: content.title.trim(),
                        });
                    }
                }
                offset += (data || []).length;
                run = !list.single && Boolean(hasNext) && (data || []).length > 0;
            }
        }
        return [...mangas.values()];
    }

    // the series and its episodes, from the data of its page (adult series lead to the login instead)
    async _getComic(alias) {
        const request = new Request(
            new URL(`/ko/comic/${alias}`, this.apiURL),
            this.requestOptions,
        );
        const response = await fetch(request);
        if (!/\/comic\//.test(new URL(response.url || request.url).pathname)) {
            throw new Error(
                'This series needs the login of an adult-verified account on the website!',
            );
        }
        const dom = this.createDOM(await response.text());
        const comic = flightFind(
            flightRows(dom),
            (value) => 'content' in value && 'episodes' in value,
        );
        if (!comic) {
            throw new Error(`The series "${alias}" was not found!`);
        }
        return comic;
    }

    async _getChapters(manga) {
        const { episodes } = await this._getComic(manga.id);
        const now = Date.now();
        const isFree = (episode) =>
            episode.coin === 0 ||
            episode.display.type === 'p' ||
            [episode.freedAt, episode.openedAt].some(
                (time) => typeof time === 'number' && time < now + FREE_LEEWAY,
            );
        return episodes.filter(isFree).map((episode) => {
            const name = episode.display.displayName;
            const title = (episode.display.title || '').trim();
            return {
                id: episode.name,
                title: !title || title.startsWith(name) ? title || name : `${name} - ${title}`,
                language: this.locale,
            };
        });
    }

    // the viewer of an episode from the data of its page: the images, whether it was bought and the signature of the images
    async _getViewer(manga, chapter) {
        const request = new Request(
            new URL(`/ko/comic/${manga}/${chapter}`, this.apiURL),
            this.requestOptions,
        );
        const dom = await this.fetchDOM(request);
        const rows = flightRows(dom);
        const state = flightFind(rows, (value) => 'episode' in value && 'media' in value);
        const permission = flightFind(
            rows,
            (value) => 'isCollected' in value && 'firstCheckType' in value,
        );
        const signature = flightFind(
            rows,
            (value) => 'Policy' in value && 'Signature' in value && 'Key-Pair-Id' in value,
        );
        if (state && permission && signature) {
            return { state, permission, signature };
        }
        const error = flightFind(
            rows,
            (value) => typeof value.code === 'number' && value.code < 0 && 'description' in value,
        );
        throw new Error(
            error
                ? String(error.description).replace(/^.*?\]\s*/, '')
                : `The episode "${chapter}" could not be read (it may need the login or a purchase)!`,
        );
    }

    async _getPages(chapter) {
        const { state, permission, signature } = await this._getViewer(
            chapter.manga.id,
            chapter.id,
        );
        const { episode, media } = state;
        const cuts =
            (media.scrollView && media.scrollView.length ? media.scrollView : media.pageView) || [];
        return cuts
            .filter((cut) => !cut.cutType || cut.cutType === 'contents')
            .map((cut) => {
                const uri = new URL(IMAGE_URL + '/' + cut.path.replace(/^\/+/, '') + '.webp');
                uri.searchParams.set('purchased', Boolean(permission.isCollected));
                uri.searchParams.set('q', 40);
                uri.searchParams.set('updated', episode.updatedAt);
                return this.createConnectorURI({
                    url: uri.href,
                    manga: chapter.manga.id,
                    chapter: chapter.id,
                    // the image is cut into tiles shuffled by the id of the episode
                    shuffle: media.imageShuffle && !cut.isGif ? episode.id : undefined,
                    signature,
                });
            });
    }

    async _handleConnectorURI(payload) {
        const load = (signature) => {
            const uri = new URL(payload.url);
            uri.searchParams.set('Policy', signature.Policy);
            uri.searchParams.set('Signature', signature.Signature);
            uri.searchParams.set('Key-Pair-Id', signature['Key-Pair-Id']);
            const request = new Request(uri, this.requestOptions);
            request.headers.set('x-referer', this.apiURL + '/');
            return fetch(request);
        };
        let response = await load(payload.signature);
        // the signature of the images lasts five minutes: an expired one is taken again from the viewer
        if (response.status === 403) {
            const { signature } = await this._getViewer(payload.manga, payload.chapter);
            response = await load(signature);
        }
        let data = await response.blob();
        if (payload.shuffle) {
            data = await this.descrambleimage(data, payload.shuffle);
        }
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }
}

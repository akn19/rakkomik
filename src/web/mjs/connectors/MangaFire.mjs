import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes, bytesToBase64, utf8ToBytes } from '../engine/Crypto.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

// the stages of the signature (`vrf`) that the website asks for on every request of its API: a substitution table, a key
// and a start value, applied one after the other (Keiyoushi: VrfSigner, HaruNeko: MangaFire)
const STAGES = [
    {
        table: 'yINlmUNho8VYJT+ibTIP+9ESiULpVEtMOoD6U6lRE0R/xwXo/Xp9NrUgC4cw/Lmo33vUyjUE40kUoEWIr/fxfNNcq2s79ShQ5NhNrFnJ4hXPwOu/SuXzIbuTQKGFvfm08E9jvCfqAtoDqvQq3dVWPQFmJjgvkISBeXY3BgANR+yVnjGbcxZ47d6kLNfZPIayTq3/YGySb1KuVZodWp/WGNAO5pfMcpaK53Hhs0allBszaMaxuouOwdxbwgxIw6YunSsXjI05Yi0j9j4eHKfSXR8Ifo/Od+8iamRfCXTyvm7NGRGYdcQ0ywcK/u6RXhrbcCm4t2eCtrDgQVecJGkQ+A==',
        key: '0Ec58JOY3uBzJK9m3zqIOpdlF7UFiax9DmA=',
        iv: 0x5a,
    },
    {
        table: 'IUFltCxD3Oc2cwCgkJffthaOg9cgPUb0LgW6H/VtfcF0kc5F25t+aWj6JH9VOhOaY0rAFdUxlDnl5BLNvwEJvQtP5qcw7vdb/K+chnbwnspSHT8mz5lqwz41TezG0hkO06FTjJZhsyNuFLDpD2ZZxQj/QIRcF90zpmQ7Byu483WsQqUE0C342HL+JXngRB6fRzxRyVTaKu83h7UYTJ0QMt6ixFh6S3F8gqkKwrGTL3jHNBsD45UnifK8+RGtishQV2K3rujLKEkiZxpr2dYcudFW4oFsDKhad3CLBvuyTqsCo4B7mL5IKQ1vXo/MOOvq1I1d8ar9X6Ttu5KF4fZgiA==',
        key: 'AAdjb1iPY8CiDmq9H34tKTBF8a3oDQ==',
        iv: 0x35,
    },
    {
        table: 'NQHlu1/wVO5EmkwQymF810qqY2xG1k2obcas4Z9mCsPEIFl9pRIjFxbJ7ybMHbBckT5Ton85E0FOeHezbh/mjlEYpmpnlXOS8dgrqeq2KfxImTh1YK9y0PeMNhzA1OQzSY9brYOJq/l2QnE/hwOeZIhPixVSKIUlDb5vLcH6RWKxkIEMuP0bDwIqQ71AJJaEaMJL7A6YtyIwoRT+L5v4aZzodN/0+3nOGsfblFjgxSfPzVDjNFeNl5P26+kEC/8AHgdrpAbt3hHz3HrRN1Y6e+JHgF7ncFWnoF0y3THL1S71WgWGCa6KtSzTCCG58n68nTyj2T3Sshk7utqCtMi/ZQ==',
        key: 'DELOJgPsVaCcblDtTGMdHzM=',
        iv: 0xba,
    },
].map(({ table, key, iv }) => ({ table: base64ToBytes(table), key: base64ToBytes(key), iv }));

/**
 * The signature of a request of the API: the path without `/api` and the parameters sorted by name, put through the
 * stages, in URL-safe Base64 without padding.
 * @param {URL} uri
 * @returns {string}
 */
function signature(uri) {
    const sorted = new URLSearchParams(uri.searchParams);
    sorted.sort();
    const query = sorted.toString();
    let data = utf8ToBytes(uri.pathname.replace(/^\/api\//, '/') + (query ? '?' + query : ''));
    for (const { table, key, iv } of STAGES) {
        const output = new Uint8Array(data.length);
        let previous = iv;
        for (let index = 0; index < data.length; index++) {
            previous = table[data[index] ^ key[index % key.length] ^ previous];
            output[index] = previous;
        }
        data = output;
    }
    return bytesToBase64(data).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The website reads everything from its JSON API (/api/titles, /api/titles/<hid>/chapters, /api/chapters/<id>), each
 * request signed with `vrf`, as the extension of Keiyoushi and HaruNeko do. A series is /title/<hid>-<slug>; the earlier
 * links (/manga/<slug>.<hid>) end with the same hid.
 */
export default class MangaFire extends Connector {
    constructor() {
        super();
        super.id = 'mangafire';
        super.label = 'MangaFire';
        this.tags = ['manga', 'english', 'french', 'japanese', 'portuguese', 'spanish'];
        this.url = 'https://mangafire.to';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    // nothing to prepare: an anti-bot check is completed by the requests themselves
    async _initializeConnector() {}

    // the hid of a series from its id or link (/title/<hid>-<slug>, earlier /manga/<slug>.<hid>)
    _hid(path) {
        const last = path.replace(/\/+$/, '').split('/').pop();
        return last.includes('.') ? last.split('.').pop() : last.split('-')[0];
    }

    async _fetchAPI(path, parameters = {}) {
        const uri = new URL('/api/' + path, this.url);
        Object.entries(parameters).forEach(([name, value]) => uri.searchParams.set(name, value));
        uri.searchParams.set('vrf', signature(uri));
        const request = new Request(uri, this.requestOptions);
        request.headers.set('accept', 'application/json');
        request.headers.set('x-requested-with', 'XMLHttpRequest');
        return this.fetchJSON(request, 2);
    }

    // the id of a series: its link on the website
    _mangaId({ hid, slug }) {
        return `/title/${hid}${slug ? '-' + slug : ''}`;
    }

    async _getMangaFromURI(uri) {
        const { data } = await this._fetchAPI(
            `titles/${this._hid(uri.pathname.split('/')[2] || '')}`,
        );
        return new Manga(this, this._mangaId(data), data.title.trim());
    }

    async _getMangas() {
        const limit = 100;
        const first = await this._fetchAPI('titles', { page: 1, limit });
        const pages = [first];
        if (first.meta && first.meta.lastPage) {
            // the website allows two requests in a second
            pages.push(
                ...(await inParallel(
                    pagesFrom(2, first.meta.lastPage),
                    (page) => this._fetchAPI('titles', { page, limit }),
                    { concurrency: 2, perSecond: 2, wait: (ms) => this.wait(ms) },
                )),
            );
        } else {
            // without the number of pages: up to the first empty one
            for (let page = 2; pages[pages.length - 1].items.length > 0; page++) {
                pages.push(await this._fetchAPI('titles', { page, limit }));
            }
        }
        const mangas = new Map();
        pages
            .flatMap(({ items }) => items)
            .forEach((item) => {
                const id = this._mangaId(item);
                mangas.set(id, { id, title: item.title.trim() });
            });
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        const hid = this._hid(manga.id);
        const chapters = [];
        for (let page = 1, last = 1; page <= last; page++) {
            const { items, meta } = await this._fetchAPI(`titles/${hid}/chapters`, {
                sort: 'number',
                order: 'desc',
                page,
                limit: 200,
            });
            last = (meta && meta.lastPage) || 1;
            chapters.push(
                ...items.map(({ id, number, name, type, language }) => ({
                    id: `chapters/${id}`,
                    title: [
                        `Ch. ${number}`,
                        name && `- ${name}`,
                        type && `(${type})`,
                        language && `(${language})`,
                    ]
                        .filter(Boolean)
                        .join(' '),
                    language: language || '',
                })),
            );
        }
        // the volumes are listed apart from the chapters
        const { items: volumes } = await this._fetchAPI(`titles/${hid}/volumes`);
        chapters.push(
            ...volumes.map(({ id, number, name, language }) => ({
                id: `volumes/${id}`,
                title: [`Vol. ${number}`, name && `- ${name}`, language && `(${language})`]
                    .filter(Boolean)
                    .join(' '),
                language: language || '',
            })),
        );
        return chapters;
    }

    async _getPages(chapter) {
        // chapters/<id> or volumes/<id>
        const { data } = await this._fetchAPI(chapter.id);
        return data.pages.map(({ url }) => new URL(url, this.url).href);
    }
}

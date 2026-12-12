import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { bytesToHex, md5Bytes } from '../../engine/Crypto.mjs';

// the API of the mobile website (h5.mangatoon.mobi), with the key that its script signs the requests with
const API_URL = 'https://sg.mangatoon.mobi';
const H5_URL = 'https://h5.mangatoon.mobi';
const SIGN_KEY = '66c10a61bd916c23f3b33810d3785d17';

// the id of a series in its address: /en/<slug>?content_id=<id>, /cn/detail/<id>, or /<id>-<slug> on fr.mangatoon.mobi
const CONTENT_ID = /(?:content_id=|\/detail\/|^(?:https?:\/\/[^/]+)?\/)(\d+)/;

/**
 * The address of the copy of an image that the reader of the website shows: a JPEG with a watermark, the WebP files are
 * encrypted.
 * @param {string} url
 * @returns {string}
 */
export function readableImage(url) {
    return url
        .replace('/encrypted/', '/watermark/')
        .replace('.webp', '.jpg')
        .replace('.e.pic.', '-e-pic.')
        .replace('.c.pic.', '-c-pic.')
        .replace('http://', 'https://');
}

/*
 * MangaToon: the lists of the website, and the chapters and pages from the API of its mobile website (the website itself
 * cuts the later free chapters short and lists no French ones), as the extension of Keiyoushi (all/mangatoon) reads them.
 * A connector sets `this.url` (the website of its language, whose first folder is the language) and `this.path` (the list
 * of the comics, its page number at the end); `this.listURL` is the host of the list when the language has its own.
 */
export default class MangaToon extends Connector {
    constructor() {
        super();
        super.id = 'mangatoon';
        super.label = 'MangaToon';
        this.tags = [];
        this.url = undefined;
        this.baseURL = 'https://mangatoon.mobi';
        this.listURL = undefined;
        this.path = undefined;
    }

    get icon() {
        return '/img/connectors/mangatoon';
    }

    /**
     * The language of the website in its addresses and in the API (cn, en, es, ...).
     * @returns {string}
     */
    get language() {
        return new URL(this.url).pathname.split('/').filter(Boolean)[0];
    }

    canHandleURI(uri) {
        return (
            (uri.origin === this.baseURL && uri.pathname.startsWith(`/${this.language}/`)) ||
            (!!this.listURL && uri.origin === new URL(this.listURL).origin)
        );
    }

    /**
     * A call of the API, signed as the script of the mobile website signs it.
     * @param {string} path
     * @param {string} id
     */
    async _fetchAPI(path, id) {
        const query = Object.entries({
            id,
            _: Math.floor(Date.now() / 1000),
            _language: this.language,
            _platform: 'web',
            _preference: 'girl',
            _v: '3.07.00',
            _webp: 'false',
        })
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([name, value]) => `${name}=${value}`)
            .join('&');
        const sign = bytesToHex(md5Bytes(path + query + SIGN_KEY));
        const request = new Request(`${API_URL}${path}?sign=${sign}&${query}`, this.requestOptions);
        request.headers.set('x-referer', H5_URL + '/');
        request.headers.set('x-origin', H5_URL);
        const data = await this.fetchJSON(request);
        return data.data;
    }

    _contentId(id) {
        const match = CONTENT_ID.exec(id);
        if (!match) {
            throw new Error(`${this.label}: the id of the series in "${id}" was not found.`);
        }
        return match[1];
    }

    async _getMangaFromURI(uri) {
        const id = this.getRootRelativeOrAbsoluteLink(
            uri.href.replace(/\/episodes(?=$|\?)/, ''),
            this.baseURL,
        );
        const detail = await this._fetchAPI('/api/content/detail', this._contentId(id));
        return new Manga(this, id, detail.title.trim());
    }

    async _getMangas() {
        // the pages of the list, until one has no next page (a language whose list moved redirects to its first page)
        const mangas = new Map();
        for (let page = 0, run = true; run; page++) {
            const uri = new URL(this.path + page, this.listURL || this.baseURL);
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions), undefined, 3);
            const before = mangas.size;
            for (const link of dom.querySelectorAll(
                'div.genre-content div.items a, div.items div.item a',
            )) {
                const title = link.querySelector('div.content-title');
                const id = this.getRootRelativeOrAbsoluteLink(link, uri.href);
                if (title && CONTENT_ID.test(id) && !mangas.has(id)) {
                    mangas.set(id, { id, title: title.textContent.trim() });
                }
            }
            run = mangas.size > before && !!dom.querySelector('span.next, div.page div.next');
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        const contentId = this._contentId(manga.id);
        const episodes = await this._fetchAPI('/api/content/episodes', contentId);
        // the chapters that cost a fee need an account
        return (episodes || [])
            .filter((episode) => !episode.is_fee)
            .map((episode) => {
                return {
                    id: `/${this.language}/watch/${contentId}/${episode.id}`,
                    title: episode.title.replace(manga.title, '').trim() || episode.title,
                };
            })
            .reverse();
    }

    async _getPages(chapter) {
        const episodeId = chapter.id.split('/').pop();
        const pictures = await this._fetchAPI('/api/cartoons/pictures', episodeId);
        return (pictures || [])
            .filter((picture) => picture.url)
            .map((picture) => readableImage(picture.url));
    }
}

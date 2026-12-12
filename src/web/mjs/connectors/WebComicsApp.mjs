import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// the answers of the API: the chapter is fine, or it has to be bought first
const CODE_OK = 1000;
const CODE_LOCKED = 1208;

export default class WebComicsApp extends Connector {
    constructor() {
        super();
        super.id = 'webcomicsapp';
        super.label = 'WebComicsApp';
        this.tags = ['webtoon', 'english'];
        this.url = 'https://webcomicsapp.com';
        this.apiURL = 'https://official-website-api.webcomicsapp.com/api/web/v4/book';
        // the language of the website and its API (English)
        this.language = 'en';
        this.languageID = '0';
        this.requestOptions.headers.set('x-referer', `${this.url}/`);
        // the website answers three requests a second (the limit Keiyoushi keeps to)
        this.throttle = 334;
    }

    canHandleURI(uri) {
        return /^(www\.)?webcomicsapp\.com$/.test(uri.hostname);
    }

    async _initializeConnector() {
        // the list and the API need no cookies or tokens of the website
    }

    async _fetchAPI(path, body) {
        const request = new Request(this.apiURL + path, {
            ...this.requestOptions,
            method: 'POST',
            body: JSON.stringify(body),
        });
        request.headers.set('content-type', 'application/json');
        request.headers.set('lang', this.languageID);
        request.headers.set('x-origin', this.url);
        return this.fetchJSON(request);
    }

    // the id of a comic is the last segment of its link (also of the ids that older versions of the website stored)
    _bookIdOf(manga) {
        return manga.id.split('/').pop();
    }

    async _getMangaFromURI(uri) {
        // a comic: /<language>/<genre>/<name>/<id>, a chapter: /<language>/<genre>/<name>/<index>/<id>
        const id = uri.pathname.split('/').filter(Boolean).pop() || '';
        if (!/^[0-9a-f]{24}$/.test(id)) {
            throw new Error('The link does not name a comic of ' + this.label);
        }
        const { data } = await this._fetchAPI('/info', { book_id: id });
        return new Manga(this, id, data.name.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const started = Date.now();
            const { list, pagination } = await this._getMangasFromPage(page);
            mangaList.push(
                ...list.map((manga) => ({ id: manga.book_id, title: manga.name.trim() })),
            );
            run = list.length > 0 && !!(pagination && pagination.next);
            if (run) {
                await this.wait(Math.max(0, this.throttle - (Date.now() - started)));
            }
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        // all genres, all statuses, the hottest first: the page lists them in the payload of Nuxt
        const uri = new URL(`/${this.language}/genres/all/all/hottest/${page}`, this.url);
        const request = new Request(uri, this.requestOptions);
        const [script] = await this.fetchDOM(request, 'script#__NUXT_DATA__');
        if (!script) {
            return { list: [], pagination: { next: false } };
        }
        const payload = JSON.parse(script.textContent);
        const index = payload.findIndex(
            (value) =>
                value &&
                typeof value === 'object' &&
                !Array.isArray(value) &&
                'list' in value &&
                'pagination' in value,
        );
        return index < 0
            ? { list: [], pagination: { next: false } }
            : this._unflatten(payload, index);
    }

    // in the payload of Nuxt every value is the index of the value in the root array (negative ones are undefined)
    _unflatten(payload, index, depth = 0) {
        const value = payload[index];
        if (depth > 64 || value === null || typeof value !== 'object') {
            return value;
        }
        const resolve = (reference) =>
            Number.isInteger(reference)
                ? this._unflatten(payload, reference, depth + 1)
                : reference;
        return Array.isArray(value)
            ? value.map(resolve)
            : Object.fromEntries(
                  Object.entries(value).map(([key, reference]) => [key, resolve(reference)]),
              );
    }

    async _getChapters(manga) {
        const { data } = await this._fetchAPI('/chapter/list', {
            book_id: this._bookIdOf(manga),
            page: 1,
            size: 9999,
            sort: 'desc',
        });
        return data.list.map((chapter) => ({
            id: `${chapter.chapter_id}/${chapter.index}`,
            title: (chapter.is_pay ? '\u{1F512} ' : '') + chapter.name.trim(),
            language: '',
        }));
    }

    async _getPages(chapter) {
        const [chapterId, index] = chapter.id.split('/');
        if (!index) {
            throw new Error(
                'The website changed, please update the list of chapters of this comic!',
            );
        }
        const { code, data } = await this._fetchAPI('/chapter/detail', {
            book_id: this._bookIdOf(chapter.manga),
            chapter_id: chapterId,
            index: parseInt(index),
        });
        if (code === CODE_LOCKED) {
            throw new Error(
                'This chapter has to be unlocked on the website (with an account) first!',
            );
        }
        if (code !== CODE_OK || !data) {
            throw new Error(`${this.label}: the chapter could not be read (code ${code})`);
        }
        return data.images.map((image) => data.base_url + image.url);
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// the client key of the API in the scripts of the website: `"x-mv-client": "<key>"`
const CLIENT_KEY = /"x-mv-client":\s*[`"']([A-Za-z0-9_-]+)[`"']/;
// the key that HaruNeko knows, for a website whose scripts no longer name it where it is looked for
const KNOWN_CLIENT_KEY = 'DxzbLXG57gF3k8tV';

/**
 * The website as the MangaCrab extension of Keiyoushi reads it: an API (/api/mv) that asks for the client key of the
 * scripts of the website in the header `x-mv-client`. A series lives at /series/<slug>, the API knows it by its number.
 */
export default class MangaCrab extends Connector {
    constructor() {
        super();
        super.id = 'mangacrab';
        super.label = 'Manga Crab';
        this.tags = ['webtoon', 'spanish'];
        this.url = 'https://es.mangacrab.org';
        this.requestOptions.headers.set('x-referer', this.url + '/');

        this.clientKey = undefined;
        // the numbers of the series by their slug
        this.mangaNumbers = new Map();
    }

    // the client key in the scripts that the home page preloads
    async _fetchClientKey() {
        const request = new Request(new URL('/', this.url), this.requestOptions);
        const links = await this.fetchDOM(request, 'link[rel="modulepreload"]');
        for (const link of links) {
            const script = new Request(
                new URL(link.getAttribute('href'), request.url),
                this.requestOptions,
            );
            const response = await this._countedFetch(script);
            const match = (await response.text()).match(CLIENT_KEY);
            if (match) {
                return match[1];
            }
        }
        console.warn(`The scripts of ${this.label} name no client key, the known one is used`);
        return KNOWN_CLIENT_KEY;
    }

    async _fetchAPI(path, searchParams = {}) {
        const uri = new URL('/api/mv' + path, this.url);
        Object.entries(searchParams).forEach(([name, value]) => uri.searchParams.set(name, value));
        const send = async (key) => {
            const request = new Request(uri, this.requestOptions);
            request.headers.set('x-mv-client', key);
            request.headers.set('accept', 'application/json');
            return this._countedFetch(request);
        };
        const stale = this.clientKey;
        this.clientKey = this.clientKey || (await this._fetchClientKey());
        let response = await send(this.clientKey);
        // the website changed its client key: the one of its scripts now
        if (response.status === 403 && stale) {
            this.clientKey = await this._fetchClientKey();
            response = await send(this.clientKey);
        }
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status})`,
            );
        }
        return response.json();
    }

    // the slug of the series at /series/<slug>/
    _mangaSlug(mangaID) {
        return new URL(mangaID, this.url).pathname.split('/').filter(Boolean)[1];
    }

    async _getMangaNumber(mangaID) {
        const slug = this._mangaSlug(mangaID);
        if (!this.mangaNumbers.has(slug)) {
            const data = await this._fetchAPI('/mangas/by-slug/' + slug);
            this.mangaNumbers.set(slug, data.id);
        }
        return this.mangaNumbers.get(slug);
    }

    async _getMangaFromURI(uri) {
        const data = await this._fetchAPI('/mangas/by-slug/' + this._mangaSlug(uri.href));
        const id = new URL(data.permalink, this.url).pathname;
        this.mangaNumbers.set(this._mangaSlug(id), data.id);
        return new Manga(this, id, data.title.trim());
    }

    async _getMangas() {
        const mangas = [];
        for (let page = 1, more = true; more; page++) {
            const data = await this._fetchAPI('/mangas', {
                page,
                per_page: 100,
                search: '',
                status: '',
                origin: '',
                chapter_type: '',
                ranking: '',
                feed: 'discover',
                nsfw: 'false',
                nsfw_only: 'false',
            });
            for (const item of data.items) {
                const id = new URL(item.permalink, this.url).pathname;
                this.mangaNumbers.set(this._mangaSlug(id), item.id);
                mangas.push({ id, title: item.title.trim() });
            }
            more = data.pagination.has_next && data.items.length > 0;
        }
        return mangas;
    }

    async _getChapters(manga) {
        const number = await this._getMangaNumber(manga.id);
        const data = await this._fetchAPI(`/mangas/${number}/chapters`, { per_page: 5000 });
        return (
            data.items
                // the VIP chapters of early access
                .filter((chapter) => !chapter.is_locked)
                .map((chapter) => ({
                    id: new URL(chapter.link, this.url).pathname,
                    title: chapter.title.trim(),
                    language: '',
                }))
        );
    }

    async _getPages(chapter) {
        const mangaID = chapter.manga ? chapter.manga.id : chapter.id;
        const number = await this._getMangaNumber(mangaID);
        const data = await this._fetchAPI(`/mangas/${number}/chapter`, {
            chapter_slug: new URL(chapter.id, this.url).pathname.split('/').filter(Boolean).pop(),
        });
        if (data.is_locked) {
            throw new Error('This chapter is locked (VIP)!');
        }
        const content = data.content || {};
        if (content.text) {
            throw new Error('The chapters of novels are not supported!');
        }
        // the image host asks for the security header of the chapter
        const header = data.security && data.security.enabled === 1 ? data.security.header : '';
        return [...(content.pages || []), ...(content.images || [])].map((url) =>
            this.createConnectorURI({ url, header }),
        );
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        if (payload.header) {
            request.headers.set('fansy', payload.header);
        }
        const response = await fetch(request);
        const data = await this._blobToBuffer(await response.blob());
        this._applyRealMime(data);
        return data;
    }
}

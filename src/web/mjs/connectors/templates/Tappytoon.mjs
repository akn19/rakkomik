import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';

/**
 * A value of the headers that the pages of the website give to their API (axios). The pages of the website are a Next.js
 * application: the value is in JSON, or in JSON inside a string of a script (with escaped quotes).
 * @param {string} html
 * @param {string} name
 * @returns {string|undefined}
 */
export function axiosHeader(html, name) {
    const match = new RegExp(`\\\\?"${name}\\\\?"\\s*:\\s*\\\\?"([^"\\\\]+)\\\\?"`).exec(html);
    return match ? match[1] : undefined;
}

/*
 * Tappytoon: the API of the website (as the extension of Keiyoushi, all/tappytoon, reads it), with the token that a page of
 * the website gives. A connector sets `this.url` (the website of its language) and `this.lang`. Only the chapters that
 * can be read without an account (free, or unlocked by the account in the browser of the application) are listed.
 */
export default class Tappytoon extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = [];
        this.url = undefined;
        this.baseURL = 'https://www.tappytoon.com';
        this.apiurl = 'https://api-global.tappytoon.com';

        this.lang = undefined;
        this.requestOptions.headers.set('x-referer', this.baseURL);
        this.requestOptions.headers.set('x-origin', this.baseURL);
    }

    get icon() {
        return '/img/connectors/tappytoon';
    }

    canHandleURI(uri) {
        // the websites of the languages share the domain: the language is the first folder of the address
        return uri.origin === this.baseURL && uri.pathname.startsWith(`/${this.lang}/`);
    }

    async _initializeConnector() {
        await this._authorize();
    }

    /**
     * The token of the API, from a page of the website (a login in the browser of the application changes it).
     */
    async _authorize() {
        const request = new Request(
            new URL(`/${this.lang}/comics/discover`, this.baseURL),
            this.requestOptions,
        );
        const response = await fetch(request);
        const html = await response.text();
        const authorization = axiosHeader(html, 'Authorization');
        const device = axiosHeader(html, 'X-Device-Uuid');
        if (!authorization || !device) {
            throw new Error(`${this.label}: the token of the API was not found on the website.`);
        }
        this.requestOptions.headers.set('Authorization', authorization);
        this.requestOptions.headers.set('X-Device-Uuid', device);
    }

    /**
     * A request to the API; a token that expired (401) is renewed once.
     * @param {string|URL} url
     * @returns {Promise<Response>}
     */
    async _fetchAPI(url, retry = true) {
        const response = await this._countedFetch(
            new Request(new URL(url, this.apiurl), this.requestOptions),
        );
        if (response.status === 401 && retry) {
            await this._authorize();
            return this._fetchAPI(url, false);
        }
        if (!response.ok) {
            let message = response.statusText;
            try {
                message = (await response.json()).message || message;
            } catch {
                // not an answer of the API
            }
            throw new Error(
                `Failed to receive content from "${response.url}" (status: ${response.status}) - ${message}`,
            );
        }
        return response;
    }

    async _getMangaFromURI(uri) {
        // /<language>/comics/<slug> or /<language>/book/<slug>: the page of the book names the id of the series
        const slug = uri.pathname.split('/').filter(Boolean)[2];
        const request = new Request(
            new URL(`/${this.lang}/book/${slug}`, this.baseURL),
            this.requestOptions,
        );
        const html = await (await fetch(request)).text();
        const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const quote = '\\\\?"';
        const match =
            new RegExp(
                `${quote}id${quote}:(\\d+),[^{}]*?${quote}slug${quote}:${quote}${escaped}${quote}`,
            ).exec(html) ||
            new RegExp(
                `${quote}slug${quote}:${quote}${escaped}${quote}[^{}]*?${quote}id${quote}:(\\d+)`,
            ).exec(html);
        if (!match) {
            throw new Error(`${this.label}: the series "${slug}" was not found.`);
        }
        const comic = await (
            await this._fetchAPI(`/comics/${match[1]}?locale=${this.lang}`)
        ).json();
        return new Manga(this, comic.id, comic.title);
    }

    async _getMangas() {
        // the list comes in pages, the address of the next one is in the header Link
        const mangas = [];
        for (let next = `/comics?locale=${this.lang}`; next;) {
            const response = await this._fetchAPI(next);
            const link = response.headers.get('link');
            next = link ? (link.match(/<([^>]+)>/) || [])[1] : undefined;
            const data = await response.json();
            mangas.push(
                ...data
                    .filter((comic) => comic.isAccessible)
                    .map((comic) => {
                        return {
                            id: comic.id,
                            title: comic.title.replace(' [DE]', '').replace(' [FR]', ''),
                        };
                    }),
            );
        }
        return mangas;
    }

    async _getChapters(manga) {
        const comic = await (
            await this._fetchAPI(`/comics/${manga.id}?locale=${this.lang}`)
        ).json();
        if (comic.ageRating && comic.ageRating.canUserRead === false) {
            throw new Error(
                `"${manga.title}" is for adults: log in to ${this.label} in the browser of the application to read it.`,
            );
        }
        const data = await (
            await this._fetchAPI(`/comics/${manga.id}/chapters?locale=${this.lang}`)
        ).json();
        return data
            .filter(
                (chapter) =>
                    chapter.isAccessible &&
                    (chapter.isFree || chapter.isUserUnlocked || chapter.isUserRented),
            )
            .map((chapter) => {
                const subtitle = (chapter.subtitle || '').trim();
                return {
                    id: chapter.id,
                    title: subtitle ? `${chapter.title} - ${subtitle}` : chapter.title,
                };
            })
            .reverse();
    }

    async _getPages(chapter) {
        // only the series marked for HD have super_high images (the others answer 404), and the API can refuse them
        const comic = await (
            await this._fetchAPI(`/comics/${chapter.manga.id}?locale=${this.lang}`)
        ).json();
        const variants = comic.isSuperHighQualitySupported ? ['super_high', 'high'] : ['high'];
        let failure;
        for (const variant of variants) {
            try {
                const data = await (
                    await this._fetchAPI(
                        `/content-delivery/contents?chapterId=${chapter.id}&variant=${variant}&locale=${this.lang}`,
                    )
                ).json();
                // the address of an image is `path` (it was `url`)
                return data.media.map((image) => this.createConnectorURI(image.path || image.url));
            } catch (error) {
                failure = error;
            }
        }
        throw failure;
    }
}

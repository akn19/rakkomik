import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';
import { opensslAesDecrypt } from '../engine/Crypto.mjs';

/*
 * Softkomik (softkomik.app, mirror v2.softkomik.online), as the Softkomik extension of Keiyoushi reads it (src/id/softkomik of
 * keiyoushi/extensions-source, 2026-12). The website is made with Next.js: the library is in the `__NEXT_DATA__` of its pages
 * (24 titles a page; the pages after the first come from the data route of Next.js, a sixth of the size), the chapters are
 * the links of the page of a manga, and the data of a chapter (`pageProps._stk`) is encrypted the way of CryptoJS with the
 * key of the bundle of the website (NEXT_PUBLIC_ENCRYPTION_KEY); it holds the images. The image hosts give an image of
 * their own (/baca-image.jpeg) to a request without the website as referrer, and keep a chapter on one of two hosts.
 */

// NEXT_PUBLIC_ENCRYPTION_KEY of the bundle of the website (Keiyoushi: pagePropsKey)
const PAGE_PROPS_KEY = 'nYTInq9MwR4pWa8yeXtu/2iO3t9nGP65WHpWEvqpEdU=';
// appended to every address of an image by the reader of the website (Keiyoushi: imageIdParam)
const IMAGE_ID = 'T4Kmwztku';
const PRIMARY_CDN = 'https://psy1.komik.im';
const SECONDARY_CDN = 'https://image.komik.im/softkomik';
// what the image hosts give instead of a page to a request that they refuse
const TRAP_IMAGE = '/baca-image.jpeg';
// the pages of the website itself: any other first segment of a path is a manga
const SITE_PAGES = ['akun', 'img', 'komik', 'u', 'api', '_next'];

/**
 * The data of a page of Next.js (`<script id="__NEXT_DATA__">`).
 */
export function nextDataOf(html) {
    const found = html.match(
        /<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/,
    );
    if (!found) {
        throw new Error('The page holds no data of Next.js!');
    }
    return JSON.parse(found[1]);
}

/**
 * The number of a chapter as the website names it: "001" is 1, "012.5" is 12.5 (Keiyoushi: formatChapterDisplay).
 */
export function chapterNumberOf(text) {
    const [whole, ...rest] = text.split('.');
    const number = parseFloat(whole);
    if (!Number.isFinite(number)) {
        return text;
    }
    return [String(number), ...rest].join('.');
}

export default class Softkomik extends Connector {
    constructor() {
        super();
        super.id = 'softkomik';
        super.label = 'Softkomik';
        this.tags = ['manga', 'manhwa', 'manhua', 'indonesian'];
        this.config = {
            url: {
                label: 'URL',
                description: `This website changes its domain from time to time (softkomik.app, v2.softkomik.online).\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: 'https://softkomik.app',
            },
        };
        Engine.Settings.addEventListener('loaded', this._applyURL.bind(this));
        Engine.Settings.addEventListener('saved', this._applyURL.bind(this));
        this._applyURL();
    }

    get url() {
        // an origin, without a slash at the end: canHandleURI compares it with the origin of a link
        return this.config.url.value.trim().replace(/\/+$/, '');
    }

    set url(value) {
        if (this.config && value) {
            this.config.url.value = value;
            Engine.Settings.save();
        }
    }

    // the image hosts want the website as referrer
    _applyURL() {
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        return (
            uri.origin === this.url ||
            /^https?:\/\/(?:www\.|v\d+\.)?softkomik\.(?:app|online)$/.test(uri.origin)
        );
    }

    async _fetchText(path) {
        const uri = new URL(path, this.url);
        const response = await fetch(new Request(uri, this.requestOptions));
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        return response.text();
    }

    /**
     * The `pageProps` of a page, decrypted when the website encrypted them (softkomik.app does, its mirror does not).
     */
    async _pagePropsOf(path) {
        const props = nextDataOf(await this._fetchText(path)).props.pageProps;
        if (!props._stk) {
            return props;
        }
        try {
            // a wrong key mostly ends in a bad padding, but one time in 256 it decrypts to something that is no JSON
            return JSON.parse(await opensslAesDecrypt(props._stk, PAGE_PROPS_KEY));
        } catch (error) {
            throw new Error(
                `The data of ${this.label} could not be decrypted, the website changed its key (${error.message})`,
            );
        }
    }

    _slugOf(path) {
        return path.split('/').filter(Boolean)[0];
    }

    async _getMangaFromURI(uri) {
        const slug = this._slugOf(uri.pathname);
        if (!slug || SITE_PAGES.includes(slug)) {
            throw new Error(`The link "${uri.href}" is no manga of ${this.label}!`);
        }
        const { data } = await this._pagePropsOf('/' + slug);
        return new Manga(this, '/' + slug, data.title.trim());
    }

    _mangasOf(library) {
        return library.data.map((manga) => ({
            id: '/' + manga.title_slug,
            title: manga.title.trim(),
            updated: manga.updated_at ? Date.parse(manga.updated_at) : undefined,
        }));
    }

    async _getMangas() {
        const first = nextDataOf(await this._fetchText('/komik/library?page=1'));
        const library = first.props.pageProps.libData;
        const page = async (number) => {
            try {
                const uri = new URL(`/_next/data/${first.buildId}/komik/library.json`, this.url);
                uri.searchParams.set('page', number);
                const { pageProps } = await this.fetchJSON(
                    new Request(uri, this.requestOptions),
                    2,
                );
                return pageProps.libData;
            } catch {
                // a new build of the website while the list is read: its page itself
                return nextDataOf(await this._fetchText(`/komik/library?page=${number}`)).props
                    .pageProps.libData;
            }
        };
        const rest = await inParallel(pagesFrom(2, library.maxPage), page, {
            concurrency: 3,
            perSecond: 4,
        });
        const seen = new Set();
        return [library, ...rest]
            .flatMap((entry) => this._mangasOf(entry))
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const slug = this._slugOf(manga.id);
        const prefix = `/${slug}/chapter/`;
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const links = await this.fetchDOM(request, `a[href^="${prefix}"]`);
        const chapters = new Map();
        for (const link of links) {
            const path = new URL(link.getAttribute('href'), this.url).pathname;
            const number = path.slice(prefix.length).split('/')[0];
            if (number && !chapters.has(path)) {
                chapters.set(path, {
                    id: path,
                    title: `Chapter ${chapterNumberOf(number)}`,
                    number,
                });
            }
        }
        // the newest first (the buttons of the first and the last chapter come before the list)
        return [...chapters.values()]
            .sort((one, other) => (parseFloat(other.number) || 0) - (parseFloat(one.number) || 0))
            .map(({ id, title }) => ({ id, title }));
    }

    async _getPages(chapter) {
        const { data, imgList } = await this._pagePropsOf(chapter.id);
        if (!imgList || imgList.length === 0) {
            // the chapters of some genres (ecchi, mature) are only shown to an account
            throw new Error(
                `The chapter "${chapter.title}" of ${this.label} has no pages, or only shows them to an account of the website.`,
            );
        }
        const flags = (data && data.data) || {};
        const host = flags.backBS3
            ? PRIMARY_CDN
            : flags.storageInter2
              ? SECONDARY_CDN
              : PRIMARY_CDN;
        return imgList.map((image) =>
            this.createConnectorURI({ image: image.replace(/^\/+/, ''), host }),
        );
    }

    async _handleConnectorURI(payload) {
        // the host of the chapter first, the other one after it
        const hosts = [
            payload.host,
            ...[PRIMARY_CDN, SECONDARY_CDN].filter((host) => host !== payload.host),
        ];
        let refused = null;
        for (const host of hosts) {
            const uri = `${host}/${payload.image}?id=${IMAGE_ID}`;
            let response = null;
            try {
                response = await fetch(new Request(uri, this.requestOptions));
            } catch (error) {
                refused = error;
                continue;
            }
            if (response.ok && !new URL(response.url || uri).pathname.endsWith(TRAP_IMAGE)) {
                const data = await this._blobToBuffer(await response.blob());
                this._applyRealMime(data);
                return data;
            }
            refused = new Error(
                new URL(response.url || uri).pathname.endsWith(TRAP_IMAGE)
                    ? `The image hosts of ${this.label} refused the page (they gave ${TRAP_IMAGE})`
                    : `Failed to receive content from "${uri}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        throw refused;
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * Soul Scans: an API of the LoneSeal family (the extension of Keiyoushi, lib-multisrc/loneseal) on the domain of the site,
 * which changes now and then, so the domain is a setting. Pages on Blogger are asked for in their full size, and the pages
 * that the site scrambles (cut into tiles that are put in another order) are put together again.
 */

// `scramble_data` of a page: "<columns>x<rows>:<the place of each tile>"
const SCRAMBLE = /^(\d+)x(\d+):(\d+(?:,\d+)*)$/;

/**
 * @param {string} [data] the `scramble_data` of a page
 * @returns {{cols: number, rows: number, order: number[]}|null}
 */
export function parseScrambleKey(data) {
    const match = SCRAMBLE.exec(data || '');
    if (!match) {
        return null;
    }
    const key = {
        cols: Number(match[1]),
        rows: Number(match[2]),
        order: match[3].split(',').map(Number),
    };
    return key.cols > 0 && key.rows > 0 && key.order.length === key.cols * key.rows ? key : null;
}

/**
 * The tile at place `from` of the scrambled image goes to place `key.order[from]`, as the reader of the site draws it.
 * @param {Blob} image
 * @param {{cols: number, rows: number, order: number[]}} key
 * @returns {Promise<Blob>} a WebP
 */
export async function unscramble(image, key) {
    const scrambled = await createImageBitmap(image);
    const width = Math.floor(scrambled.width / key.cols);
    const height = Math.floor(scrambled.height / key.rows);
    if (width === 0 || height === 0) {
        throw new Error('Failed to read the scrambled image!');
    }
    const canvas = new OffscreenCanvas(width * key.cols, height * key.rows);
    const context = canvas.getContext('2d');
    key.order.forEach((to, from) => {
        context.drawImage(
            scrambled,
            (from % key.cols) * width,
            Math.floor(from / key.cols) * height,
            width,
            height,
            (to % key.cols) * width,
            Math.floor(to / key.cols) * height,
            width,
            height,
        );
    });
    return canvas.convertToBlob({ type: 'image/webp', quality: 1 });
}

/**
 * An image on Blogger is asked for in its full size (`s0`): its address names a size (`/s1600/`, `=w800-h1200`), which
 * makes a long page small.
 * @param {string} url
 * @returns {string}
 */
export function fullResolution(url) {
    if (!url.includes('googleusercontent.com') && !url.includes('bp.blogspot.com')) {
        return url;
    }
    return url.replace(/=[swh]\d+[^/?]*($|\?)/gi, '=s0$1').replace(/\/[swh]\d+[^/]*\//gi, '/s0/');
}

export default class SoulsSans extends Connector {
    constructor() {
        super();
        super.id = 'soulscans';
        super.label = 'Soul Scans';
        this.tags = ['manga', 'manhwa', 'manhua', 'indonesian'];
        this.config = {
            url: {
                label: 'URL',
                description: `This website changes its domain regularly.\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: 'https://s2.soulscans.fit',
            },
        };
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

    // the API is on the domain of the site
    get api() {
        return this.url + '/api/';
    }

    canHandleURI(uri) {
        // the links of the earlier domains (soulscans.asia, soulscans.org, ...) as well
        return (
            uri.origin === this.url ||
            /^https?:\/\/([a-z0-9-]+\.)?soulscans\.(fit|asia|org|my\.id)$/.test(uri.origin)
        );
    }

    _apiRequest(path) {
        return new Request(new URL(path, this.api), this.requestOptions);
    }

    async _getMangaFromURI(uri) {
        // the page of a series (/comic/<slug>) or of one of its chapters (/comic/<slug>/chapter/<chapter>)
        const segments = uri.pathname.split('/').filter(Boolean);
        const slug = segments[0] === 'comic' && segments[1] ? segments[1] : segments.pop();
        const data = await this.fetchJSON(this._apiRequest(`series/comic/${slug}`));
        return new Manga(this, data.slug, data.title.trim());
    }

    /**
     * The list: the first page names the number of pages (100 series a page, some 60 pages), the others are asked for four
     * at a time. Without that number the pages are asked for one after the other until one is empty.
     */
    async _getMangas() {
        const first = await this._searchPage(1);
        const last = Number(first.total_pages ?? (first.meta && first.meta.total_pages));
        if (!last) {
            const mangaList = this._mangasOf(first);
            for (let page = 2, run = mangaList.length > 0; run; page++) {
                const mangas = await this._getMangasFromPage(page);
                run = mangas.length > 0;
                mangaList.push(...mangas);
            }
            return mangaList;
        }
        const pages = await inParallel(pagesFrom(2, last), (page) => this._searchPage(page), {
            concurrency: 4,
            perSecond: 4,
            wait: this.wait.bind(this),
        });
        return [first, ...pages].flatMap((data) => this._mangasOf(data));
    }

    _searchPage(page) {
        const uri = new URL('search', this.api);
        uri.searchParams.set('type', 'COMIC');
        uri.searchParams.set('page', page);
        uri.searchParams.set('limit', '100');
        return this.fetchJSON(new Request(uri, this.requestOptions));
    }

    async _getMangasFromPage(page) {
        return this._mangasOf(await this._searchPage(page));
    }

    _mangasOf(data) {
        return data.data.map((entry) => {
            return {
                id: entry.slug,
                title: entry.title.trim(),
                // the order of the list by the last update
                updated: Date.parse(entry.updated_at) || undefined,
            };
        });
    }

    async _getChapters(manga) {
        const data = await this.fetchJSON(this._apiRequest(`series/comic/${manga.id}`));
        return data.units.map((unit) => {
            const title = unit.number ? `Chapter ${Number(unit.number)}` : unit.title;
            return {
                id: unit.slug,
                title: unit.is_locked ? `🔒 ${title}` : title,
            };
        });
    }

    async _getPages(chapter) {
        const data = await this.fetchJSON(
            this._apiRequest(`series/comic/${chapter.manga.id}/chapter/${chapter.id}`),
        );
        const details = data.chapter || {};
        const pages = details.pages || [];
        if (pages.length === 0) {
            if (details.rate_limited) {
                throw new Error('Soul Scans limits the requests, try again later.');
            }
            if (details.is_locked || details.password_required) {
                throw new Error(`"${chapter.title}" is locked on Soul Scans.`);
            }
            if (details.login_required) {
                throw new Error(`"${chapter.title}" needs a login on Soul Scans.`);
            }
        }
        if (
            details.is_scrambled &&
            pages.length > 0 &&
            pages.every((page) => !page.scramble_data)
        ) {
            throw new Error(
                'The images of this chapter are scrambled without the key of the site.',
            );
        }
        return pages.map((page) => {
            const url = fullResolution(page.image_url.replace(/^http:/, 'https:'));
            return page.scramble_data
                ? this.createConnectorURI({ url, scramble: page.scramble_data })
                : url;
        });
    }

    async _handleConnectorURI(payload) {
        const response = await fetch(new Request(payload.url, this.requestOptions));
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${payload.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const image = await response.blob();
        const key = parseScrambleKey(payload.scramble);
        return this._blobToBuffer(key ? await unscramble(image, key) : image);
    }
}

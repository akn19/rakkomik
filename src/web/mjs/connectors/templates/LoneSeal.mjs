import Connector from '../../engine/Connector.mjs';
import { inParallel, pagesFrom } from '../../engine/Parallel.mjs';

/*
 * LoneSeal: the API of a family of Indonesian websites (Soul Scans, Ainz Scans, ...; the theme loneseal of the extensions of
 * Keiyoushi). The pages of a chapter come with their image, which is asked for in its full size on Blogger, and some are
 * scrambled: cut into tiles that are put in another order, with the key in `scramble_data`. A connector of the theme
 * sets `this.api` (the address of the API, with a slash at the end) and can leave out pages that are advertisements.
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

export default class LoneSeal extends Connector {
    /**
     * The list: the first page of the search names the number of pages (100 series a page), the others are asked for four
     * at a time. Without that number the pages are asked for one after the other until one is empty. Each series has the
     * date of its last update.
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
        for (const [name, value] of Object.entries(this._searchOrder || {})) {
            uri.searchParams.set(name, value);
        }
        return this.fetchJSON(new Request(uri, this.requestOptions));
    }

    async _getMangasFromPage(page) {
        return this._mangasOf(await this._searchPage(page));
    }

    _mangasOf(data) {
        return data.data.map((entry) => {
            return {
                id: entry.slug,
                title: this._titleOf(entry),
                // the order of the list by the last update
                updated: Date.parse(entry.updated_at) || undefined,
            };
        });
    }

    /**
     * The title of a series of the search.
     * @param {{ title: string }} entry
     * @returns {string}
     */
    _titleOf(entry) {
        return entry.title.trim();
    }

    /**
     * Whether the image of a page is an advertisement that the website adds to its chapters.
     * @param {string} url
     * @returns {boolean}
     */
    _isAdPage(_url) {
        return false;
    }

    async _getPages(chapter) {
        // the images are asked for as the reader of the website asks for them, with its origin as Referer (as the
        // extension of Keiyoushi does): without it an image came back as a page of 404; the domain can change, so the
        // Referer is set here and not in the constructor
        this.requestOptions.headers.set('x-referer', this.url + '/');
        const data = await this.fetchJSON(
            new Request(
                new URL(`series/comic/${chapter.manga.id}/chapter/${chapter.id}`, this.api),
                this.requestOptions,
            ),
        );
        const details = data.chapter || {};
        const pages = (details.pages || []).filter(
            (page) => !this._isAdPage(new URL(page.image_url, this.api).href),
        );
        if (pages.length === 0) {
            if (details.rate_limited) {
                throw new Error(`${this.label} limits the requests, try again later.`);
            }
            if (details.is_locked || details.password_required) {
                throw new Error(`"${chapter.title}" is locked on ${this.label}.`);
            }
            if (details.login_required) {
                throw new Error(`"${chapter.title}" needs a login on ${this.label}.`);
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
            const url = fullResolution(
                new URL(page.image_url, this.api).href.replace(/^http:/, 'https:'),
            );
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

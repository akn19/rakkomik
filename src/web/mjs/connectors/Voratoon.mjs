import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Voratoon: a Next.js site (App Router) that hands its data to its pages only (the proxy of its API, /api/proxy, is
 * gone). A page asked for with the header `RSC: 1` answers the flight data of React, which holds the series of the list
 * (/browse), a series with its chapters (/series/<slug>) and the images of a chapter (/series/<slug>/chapter/<n>), as the
 * extension of Keiyoushi (id/voratoon) reads them. A chapter whose images are not in its data is read from its page in a
 * window, where the reader shows them.
 */

const NEWLINE = 0x0a;
const COLON = 0x3a;
const COMMA = 0x2c;
const TEXT_ROW = 0x54;

/**
 * The JSON values of the rows of a flight answer of React (`<id>:<value>\n`). A text row (`<id>:T<length in hex>,<text>`)
 * is counted in bytes of UTF-8 and has no line end; the rows of modules and hints (`I[...]`, `HL[...]`) are left out.
 * @param {string} text
 * @returns {*[]}
 */
export function flightValues(text) {
    const bytes = new TextEncoder().encode(text);
    const decoder = new TextDecoder();
    const values = [];
    let index = 0;
    while (index < bytes.length) {
        const colon = bytes.indexOf(COLON, index);
        if (colon < 0) {
            break;
        }
        const start = colon + 1;
        if (bytes[start] === TEXT_ROW) {
            const comma = bytes.indexOf(COMMA, start);
            const length = parseInt(decoder.decode(bytes.subarray(start + 1, comma)), 16);
            if (comma < 0 || Number.isNaN(length)) {
                break;
            }
            index = comma + 1 + length;
            continue;
        }
        let end = bytes.indexOf(NEWLINE, start);
        end = end < 0 ? bytes.length : end;
        const row = decoder.decode(bytes.subarray(start, end));
        if (!/^[A-Z]/.test(row)) {
            try {
                values.push(JSON.parse(row));
            } catch {
                // a row that is no JSON
            }
        }
        index = end + 1;
    }
    return values;
}

/**
 * The first object in the flight answer that has all the `keys` (Keiyoushi: extractNextJs).
 * @param {string} text
 * @param {string[]} keys
 * @returns {object|undefined}
 */
export function findInFlight(text, keys) {
    const visit = (value) => {
        if (!value || typeof value !== 'object') {
            return undefined;
        }
        if (!Array.isArray(value) && keys.every((key) => key in value)) {
            return value;
        }
        for (const child of Array.isArray(value) ? value : Object.values(value)) {
            const found = visit(child);
            if (found) {
                return found;
            }
        }
        return undefined;
    };
    for (const value of flightValues(text)) {
        const found = visit(value);
        if (found) {
            return found;
        }
    }
    return undefined;
}

// the number of a chapter as its address has it: 12, 12.5 (not 12.0)
const chapterNumber = (chapter) =>
    String(Number((chapter.data && chapter.data.index) ?? chapter.chapterIndex ?? 0));

export default class Voratoon extends Connector {
    constructor() {
        super();
        super.id = 'voratoon';
        super.label = 'Voratoon';
        this.tags = ['manga', 'manhwa', 'manhua', 'indonesian'];
        this.config = {
            url: {
                label: 'URL',
                description: `This website changes its domain regularly.\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: 'https://voratoon.co',
            },
        };

        // the pages and the images want the website as origin and referrer, which follows the setting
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

    canHandleURI(uri) {
        // the links of the earlier domains (v1, v2, ... of voratoon.com) as well
        return uri.origin === this.url || /^https?:\/\/v\d+\.voratoon\.com$/.test(uri.origin);
    }

    _applyURL() {
        this.requestOptions.headers.set('x-referer', this.url + '/');
        this.requestOptions.headers.set('x-origin', this.url);
    }

    /**
     * The flight data of a page of the website, as its own navigation asks for it, and the object in it that has `keys`.
     * @param {string} path
     * @param {string[]} keys
     */
    async _flight(path, keys) {
        const request = new Request(new URL(path, this.url), this.requestOptions);
        request.headers.set('rsc', '1');
        request.headers.set('accept', '*/*');
        request.headers.set('x-sec-fetch-site', 'same-origin');
        const response = await this._countedFetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${request.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const found = findInFlight(await response.text(), keys);
        if (!found) {
            throw new Error(`The page "${request.url}" holds no ${keys.join(' and ')}.`);
        }
        return found;
    }

    async _getMangaFromURI(uri) {
        // the page of a series (/series/<slug>) or of one of its chapters (/series/<slug>/chapter/<n>)
        const [, kind, slug] = uri.pathname.split('/');
        if (kind !== 'series' || !slug) {
            throw new Error(`This is no link of a series of Voratoon: ${uri.href}`);
        }
        const { series } = await this._flight(`/series/${slug}`, ['series', 'chapters']);
        const { data } = series[0];
        return new Manga(this, data.slug || slug, data.title.trim());
    }

    async _getMangas() {
        const mangas = [];
        for (let page = 1, last = 1; page <= last; page++) {
            // the website takes three requests a second
            if (page > 1) {
                await this.wait(350);
            }
            const { series, seriesMeta } = await this._flight(`/browse?page=${page}&sort=az`, [
                'series',
                'seriesMeta',
            ]);
            last = (seriesMeta && seriesMeta.lastPage) || page;
            mangas.push(
                ...series.map(({ id, updatedAt, data }) => ({
                    id: data.slug || String(id),
                    title: data.title.trim(),
                    // the order of the list by the last update
                    updated: Date.parse(updatedAt) || undefined,
                })),
            );
        }
        return mangas;
    }

    async _getChapters(manga) {
        const { chapters } = await this._flight(`/series/${manga.id}`, ['series', 'chapters']);
        return chapters.map((chapter) => {
            const number = chapterNumber(chapter);
            const title = chapter.data && chapter.data.title;
            return {
                id: number,
                title: title ? `Chapter ${number}: ${title.trim()}` : `Chapter ${number}`,
            };
        });
    }

    async _getPages(chapter) {
        const chapterUrl = `${this.url}/series/${chapter.manga.id}/chapter/${chapter.id}`;
        const { chapter: data } = await this._flight(new URL(chapterUrl).pathname, [
            'series',
            'chapter',
        ]);
        let images = (data.data && data.data.images) || [];
        if (images.length === 0) {
            images = await this._readerImages(chapterUrl);
        }
        return images.map((url) => this.createConnectorURI({ url, referer: chapterUrl }));
    }

    /**
     * The images that the reader of the page of a chapter shows, for a chapter whose data has none (keiyoushi waits 25 s).
     */
    async _readerImages(chapterUrl) {
        const script = `new Promise((resolve, reject) => {
            const started = Date.now();
            const poll = () => {
                const images = [...document.querySelectorAll('img[data-chapter-page], [data-reader-chapter-id] img')]
                    .map((image) => image.getAttribute('data-chapter-page') || image.src)
                    .filter((source) => /^https?:\\/\\//.test(source || ''));
                if (images.length > 0) {
                    resolve([...new Set(images)]);
                } else if (Date.now() - started > 25000) {
                    reject(new Error('No images were found in the reader of the chapter!'));
                } else {
                    setTimeout(poll, 500);
                }
            };
            poll();
        })`;
        return Engine.Request.fetchUI(new Request(chapterUrl, this.requestOptions), script, 60000);
    }

    async _handleConnectorURI(payload) {
        // as the image of the reader: from the page of the chapter
        const request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', payload.referer);
        request.headers.set('x-sec-fetch-dest', 'image');
        request.headers.set(
            'accept',
            'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        );
        const response = await fetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${payload.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        return this._blobToBuffer(await response.blob());
    }
}

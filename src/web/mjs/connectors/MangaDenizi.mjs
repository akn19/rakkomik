import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

// the seeds of the shuffles of the tiles of a scrambled image (`tiled-v1` of the reader of the website)
const SEED_FALLBACK = 2463534242;
const SEED_COLUMNS = 2246822507;
const SEED_ROWS = 2654435769;

/**
 * The order of the tiles of a row or a column: a Fisher-Yates shuffle driven by a 32-bit xorshift generator.
 * @param {number} length
 * @param {number} seed
 * @returns {number[]}
 */
function shuffleTiles(length, seed) {
    const order = Array.from({ length: Math.max(1, length) }, (_, index) => index);
    let state = seed >>> 0 || SEED_FALLBACK;
    const next = () => {
        state = (state ^ (state << 13)) >>> 0;
        state = (state ^ (state >>> 17)) >>> 0;
        state = (state ^ (state << 5)) >>> 0;
        return state;
    };
    for (let last = order.length - 1; last > 0; last--) {
        const index = next() % (last + 1);
        [order[last], order[index]] = [order[index], order[last]];
    }
    return order;
}

/**
 * A side of an image cut into `pieces` stripes of (nearly) the same size.
 * @param {number} total
 * @param {number} pieces
 * @returns {{offset: number, length: number}[]}
 */
function sliceSide(total, pieces) {
    const size = Math.max(1, total);
    const count = Math.max(1, Math.min(pieces, size));
    return Array.from({ length: count }, (_, index) => {
        const offset = Math.floor((index * size) / count);
        const end = Math.floor(((index + 1) * size) / count);
        return { offset, length: Math.max(1, end - offset) };
    });
}

/**
 * The tiles to copy for a scrambled image, as the MangaDenizi extension of Keiyoushi unscrambles it.
 * @param {number} width
 * @param {number} height
 * @param {number} grid
 * @param {number} seed
 * @returns {{sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number}[]}
 */
function unscrambleTiles(width, height, grid, seed) {
    const count = Math.max(1, Math.min(grid, width, height));
    const columns = sliceSide(width, count);
    const rows = sliceSide(height, count);
    const columnOrder = shuffleTiles(count, ((seed >>> 0) ^ SEED_COLUMNS) >>> 0 || SEED_FALLBACK);
    const rowOrder = shuffleTiles(count, ((seed >>> 0) ^ SEED_ROWS) >>> 0 || SEED_FALLBACK);
    // the scrambled image lays the stripes out one after the other in the shuffled order
    const lay = (stripes, order) => {
        let offset = 0;
        return order.map((index) => {
            const length = stripes[index] ? stripes[index].length : 1;
            const stripe = { offset, length };
            offset += length;
            return stripe;
        });
    };
    const scrambledColumns = lay(columns, columnOrder);
    const scrambledRows = lay(rows, rowOrder);
    const tiles = [];
    for (let row = 0; row < count; row++) {
        const target = rows[rowOrder[row]];
        const source = scrambledRows[row];
        for (let column = 0; column < count; column++) {
            const targetColumn = columns[columnOrder[column]];
            const sourceColumn = scrambledColumns[column];
            tiles.push({
                sx: sourceColumn.offset,
                sy: source.offset,
                sw: sourceColumn.length,
                sh: source.length,
                dx: targetColumn.offset,
                dy: target.offset,
                dw: targetColumn.length,
                dh: target.length,
            });
        }
    }
    return tiles;
}

// The website left the theme for its own API (read as the extension of Keiyoushi reads it)
export default class MangaDenizi extends Connector {
    constructor() {
        super();
        super.id = 'mangadenizi';
        super.label = 'MangaDenizi';
        this.tags = ['manga', 'high-quality', 'turkish', 'scanlation'];
        this.url = 'https://mangadenizi.net';
    }

    // the website is read through its API: no window is needed
    async _initializeConnector() {}

    _apiRequest(path) {
        const request = new Request(new URL('/api/v1/' + path, this.url), this.requestOptions);
        request.headers.set('Accept', 'application/json');
        request.headers.set('x-referer', this.url + '/manga');
        return request;
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.match(/^\/manga\/([^/]+)/)[1];
        const { data } = await this.fetchJSON(this._apiRequest('web/manga/' + slug));
        return new Manga(this, '/manga/' + data.manga.slug, data.manga.title.trim());
    }

    async _getMangas() {
        const page = async (number) => {
            const { data } = await this.fetchJSON(this._apiRequest(`web/manga?page=${number}`));
            return data.manga;
        };
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.last_page || 1), page, {
            concurrency: 2,
            perSecond: 2,
            wait: (ms) => this.wait(ms),
        });
        const seen = new Set();
        return [first, ...rest]
            .flatMap((entry) => entry.data)
            .map((manga) => ({ id: '/manga/' + manga.slug, title: manga.title.trim() }))
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const slug = manga.id.split('/').pop();
        const { data } = await this.fetchJSON(this._apiRequest('web/manga/' + slug));
        return data.manga.chapters.map((chapter) => ({
            id: `/read/${data.manga.slug}/${chapter.slug}`,
            title: `Bölüm ${chapter.number}` + (chapter.title ? ': ' + chapter.title.trim() : ''),
            language: 'tr',
        }));
    }

    async _getPages(chapter) {
        const [, , manga, slug] = chapter.id.split('/');
        const { pages } = await this.fetchJSON(this._apiRequest(`reader/${manga}/${slug}`));
        return pages.map((page) => {
            const { method, grid, seed } = page.scramble || {};
            const scrambled = method === 'tiled-v1' && grid > 0 && Number.isFinite(seed);
            return this.createConnectorURI(
                scrambled ? { url: page.image_url, grid, seed } : { url: page.image_url },
            );
        });
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        const response = await fetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${payload.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        if (!payload.grid) {
            const data = await this._blobToBuffer(await response.blob());
            this._applyRealMime(data);
            return data;
        }
        const image = await createImageBitmap(await response.blob());
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        for (const tile of unscrambleTiles(image.width, image.height, payload.grid, payload.seed)) {
            context.drawImage(
                image,
                tile.sx,
                tile.sy,
                tile.sw,
                tile.sh,
                tile.dx,
                tile.dy,
                tile.dw,
                tile.dh,
            );
        }
        const blob = await new Promise((resolve) => {
            canvas.toBlob(
                resolve,
                Engine.Settings.recompressionFormat.value,
                parseFloat(Engine.Settings.recompressionQuality.value) / 100,
            );
        });
        return this._blobToBuffer(blob);
    }
}

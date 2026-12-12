import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel } from '../engine/Parallel.mjs';
import { sha256Hex, sha512Hex } from '../engine/Crypto.mjs';

// the genres of the search of the website (as the extension of Keiyoushi, ja/magazinepocket, names them): with the series
// of the week they make the list of the website
const GENRES = Array.from({ length: 66 }, (_, index) => index + 1);

// the characters of the seed of a scrambled image, for an even and an odd id of a series (from the WASM of the reader)
const CHARSET_EVEN = 'svdk0m7acl';
const CHARSET_ODD = 'q6jtf2xnog';

/**
 * The order of the 4x4 tiles of a scrambled image: the tile `source` goes to the place `dest`, as the reader of the website
 * draws them (a xorshift32 from the seed of the chapter).
 * @param {string} seed the scramble_seed of the chapter
 * @param {number} titleId
 * @param {number} episodeId
 * @returns {{source: number, dest: number}[]}
 */
export function tileOrder(seed, titleId, episodeId) {
    const charset = titleId % 2 === 0 ? CHARSET_EVEN : CHARSET_ODD;
    let parsed = 0n;
    for (const char of seed) {
        const index = charset.indexOf(char);
        if (index === -1) {
            break;
        }
        parsed = (parsed * 10n + BigInt(index)) & 0xffffffffffffffffn;
    }
    let state = (Number(parsed & 0xffffffffn) ^ ((titleId + episodeId) >>> 0)) >>> 0;
    const pairs = [];
    for (let index = 0; index < 16; index++) {
        state = (state ^ (state << 13)) >>> 0;
        state = (state ^ (state >>> 17)) >>> 0;
        state = (state ^ (state << 5)) >>> 0;
        pairs.push({ value: state, index });
    }
    pairs.sort((a, b) => a.value - b.value);
    return pairs.map((pair, dest) => ({ source: pair.index, dest }));
}

/*
 * Magazine Pocket (pocket.shonenmagazine.com): the API of the website, as the extension of Keiyoushi (ja/magazinepocket)
 * reads it. Each request carries a hash of its parameters, and the images of the chapters are scrambled (4x4 tiles in an
 * order that comes from a seed). Chapters that cost points need an account.
 */
export default class ShonenMagazinePocket extends Connector {
    constructor() {
        super();
        super.id = 'shonenmagazine-pocket';
        super.label = 'マガジンポケット (Shonen Magazine Pocket)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://pocket.shonenmagazine.com';
        this.api = 'https://api.pocket.shonenmagazine.com';
    }

    async _initializeConnector() {
        // everything comes from the API, no window is needed
    }

    /**
     * The hash of the parameters of a request that the API asks for (X-Manga-Hash), with the empty cookie of the birthday.
     * @param {Record<string, string>} params
     * @returns {Promise<string>}
     */
    async _hash(params) {
        const hashed = async (key, value) => `${sha256Hex(key)}_${await sha512Hex(value)}`;
        const parts = [];
        for (const key of Object.keys(params).sort()) {
            parts.push(await hashed(key, String(params[key])));
        }
        return sha512Hex(sha256Hex(parts.join(',')) + (await hashed('', '')));
    }

    /**
     * A request to the API, with its hash.
     * @param {string} path
     * @param {Record<string, string>} [params] the query, or the form of a POST
     * @param {{ clientId?: string, post?: boolean }} [options]
     */
    async _apiRequest(path, params = {}, options = {}) {
        const uri = new URL(path, this.api);
        const init = { ...this.requestOptions };
        if (options.post) {
            init.method = 'POST';
            init.body = new URLSearchParams(params).toString();
        } else {
            Object.entries(params).forEach(([name, value]) => uri.searchParams.set(name, value));
        }
        const request = new Request(uri, init);
        request.headers.set('accept', 'application/json');
        request.headers.set('x-origin', this.url);
        request.headers.set('x-referer', this.url + '/');
        request.headers.set('X-Manga-Platform', '3');
        request.headers.set('X-Manga-Is-Crawler', 'false');
        request.headers.set('X-Manga-Hash', await this._hash(params));
        if (options.clientId) {
            request.headers.set('X-Manga-Client-Id', options.clientId);
        }
        if (options.post) {
            request.headers.set('content-type', 'application/x-www-form-urlencoded');
        }
        return request;
    }

    /**
     * The id of the account (logged in, in the browser of the application) or "0".
     * @returns {Promise<string>}
     */
    async _clientId() {
        const find = (value) => {
            if (Array.isArray(value)) {
                return value.map(find).find((id) => id !== undefined);
            }
            if (value && typeof value === 'object') {
                if (value.user_id !== undefined && value.user_id !== null) {
                    return String(value.user_id);
                }
                return Object.values(value)
                    .map(find)
                    .find((id) => id !== undefined);
            }
            return undefined;
        };
        try {
            return find(await this.fetchJSON(await this._apiRequest('/account'))) || '0';
        } catch {
            return '0';
        }
    }

    _titleId(id) {
        return String(id).padStart(5, '0');
    }

    async _getTitle(id) {
        const data = await this.fetchJSON(
            await this._apiRequest('/title/list', { title_id_list: this._titleId(id) }),
        );
        const title = (data.title_list || [])[0];
        if (!title) {
            throw new Error(`${this.label}: the series ${id} was not found.`);
        }
        return title;
    }

    async _getMangaFromURI(uri) {
        // /title/<id> or /title/<id>/episode/<id>
        const match = uri.pathname.match(/\/title\/(\d+)/);
        if (!match) {
            throw new Error(`The address "${uri.href}" is no series of ${this.label}!`);
        }
        const title = await this._getTitle(match[1]);
        return new Manga(this, this._titleId(title.title_id), title.title_name.trim());
    }

    async _getMangas() {
        const requests = [
            () => this._apiRequest('/web/title/weekly'),
            ...GENRES.map(
                (genre) => () =>
                    this._apiRequest('/search/title', { genre_id: genre, limit: 99999 }),
            ),
        ];
        const lists = await inParallel(
            requests,
            async (request) => {
                const data = await this.fetchJSON(await request());
                return data.title_list || data.search_title_list || [];
            },
            { concurrency: 3, perSecond: 3, wait: this.wait.bind(this) },
        );
        const mangas = new Map();
        for (const title of lists.flat()) {
            const id = this._titleId(title.title_id);
            if (!mangas.has(id)) {
                mangas.set(id, { id, title: title.title_name.trim() });
            }
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        const title = await this._getTitle(manga.id);
        const ids = title.episode_id_list || [];
        if (ids.length === 0) {
            return [];
        }
        const clientId = await this._clientId();
        const episodes = [];
        for (let index = 0; index < ids.length; index += 50) {
            const list = ids.slice(index, index + 50).join(',');
            const data = await this.fetchJSON(
                await this._apiRequest(
                    '/episode/list',
                    { episode_id_list: list },
                    { clientId, post: true },
                ),
            );
            episodes.push(...(data.episode_list || []));
        }
        return episodes
            .map((episode) => {
                // an episode that costs points, is not free (badge 3) and is not rented needs an account
                const locked =
                    (episode.point || 0) > 0 && episode.badge !== 3 && !episode.rental_finish_time;
                return {
                    id: String(episode.episode_id),
                    title: (locked ? '🔒 ' : '') + episode.episode_name.trim(),
                };
            })
            .reverse();
    }

    async _getPages(chapter) {
        const request = await this._apiRequest(
            '/web/episode/viewer',
            { episode_id: chapter.id },
            { clientId: await this._clientId() },
        );
        const response = await this._countedFetch(request);
        if (response.status === 400) {
            throw new Error(
                `"${chapter.title}" needs an account on ${this.label}: log in and rent or buy it in the browser of the application.`,
            );
        }
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${request.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const data = await response.json();
        return (data.page_list || []).map((url) =>
            this.createConnectorURI({
                url,
                seed: data.scramble_seed,
                titleId: data.title_id,
                episodeId: data.episode_id,
            }),
        );
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        const response = await fetch(request);
        const blob = await response.blob();
        if (!payload.seed) {
            const data = await this._blobToBuffer(blob);
            this._applyRealMime(data);
            return data;
        }
        return this._blobToBuffer(await this._unscramble(blob, payload));
    }

    /**
     * The image put together again: 4x4 tiles of a size that is a multiple of 8, the strips right of and below them are
     * not scrambled.
     * @param {Blob} blob
     * @param {{ seed: string, titleId: number, episodeId: number }} key
     * @returns {Promise<Blob>}
     */
    async _unscramble(blob, key) {
        const image = await createImageBitmap(blob);
        const width = image.width;
        const height = image.height;
        const tileWidth = Math.floor(width / 32) * 8;
        const tileHeight = Math.floor(height / 32) * 8;
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext('2d');
        for (const { source, dest } of tileOrder(key.seed, key.titleId, key.episodeId)) {
            context.drawImage(
                image,
                (source % 4) * tileWidth,
                Math.floor(source / 4) * tileHeight,
                tileWidth,
                tileHeight,
                (dest % 4) * tileWidth,
                Math.floor(dest / 4) * tileHeight,
                tileWidth,
                tileHeight,
            );
        }
        const tilesWidth = tileWidth * 4;
        const tilesHeight = tileHeight * 4;
        if (width > tilesWidth) {
            context.drawImage(
                image,
                tilesWidth,
                0,
                width - tilesWidth,
                height,
                tilesWidth,
                0,
                width - tilesWidth,
                height,
            );
        }
        if (height > tilesHeight) {
            context.drawImage(
                image,
                0,
                tilesHeight,
                tilesWidth,
                height - tilesHeight,
                0,
                tilesHeight,
                tilesWidth,
                height - tilesHeight,
            );
        }
        return canvas.convertToBlob({
            type: Engine.Settings.recompressionFormat.value,
            quality: parseFloat(Engine.Settings.recompressionQuality.value) / 100,
        });
    }
}

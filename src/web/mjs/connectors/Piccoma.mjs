import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * Piccoma (piccoma.com), as the Piccoma extension of Keiyoushi (src/ja/piccoma of keiyoushi/extensions-source, 2026-12)
 * and HaruNeko read it: the list comes from the genre pages of /web/next_page/list (HaruNeko, a few at a time), the
 * chapters from the episode and volume lists of a product, and the pages from the `_pdata_` object in the script of the
 * viewer (no window is needed). Scrambled images are cut into 50 px tiles, shuffled per tile size with a seed from the
 * address of the image: its checksum, rotated by the digit sum of `expires`, with the bits of a mask flipped (the WASM
 * of the viewer).
 */

// the bits of the seed that the viewer flips (Keiyoushi: BITMASK, 0x3162C7)
const SEED_MASK = 3236551;
const TILE_SIZE = 50;

// turn the object literal of `_pdata_` into JSON (Keiyoushi: getPageList); the title, which may hold any character, is
// dropped up to its own closing quote
const TITLE_REGEX = /['"]?title['"]?\s*:\s*(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"),?/g;
const UNQUOTED_KEY_REGEX = /([{,]\s*)([a-zA-Z0-9_]+)\s*:/g;
const TRAILING_COMMA_REGEX = /,\s*([}\]])/g;

export default class Piccoma extends Connector {
    constructor() {
        super();
        super.id = 'piccoma';
        super.label = 'Piccoma';
        this.tags = ['manga', 'webtoon', 'japanese'];
        this.url = 'https://piccoma.com';
        this.viewer = '/web/viewer/';
    }

    canHandleURI(uri) {
        return new RegExp('^https://(jp\\.)?piccoma.com/web/product/\\d+').test(uri);
    }

    async _getMangaFromURI(uri) {
        const id = uri.pathname.match(/\/web\/product\/(\d+)/)[1];
        const [element] = await this.fetchDOM(
            new Request(new URL('/web/product/' + id, this.url), this.requestOptions),
            '.PCM-productTitle, .PCM-headTitle_name',
        );
        return new Manga(this, id, element.textContent.trim());
    }

    async _getMangas() {
        const genres = [1, 2, 3, 4, 5, 6, 7, 9, 10];
        const mangas = new Map();
        for (const genre of genres) {
            const first = await this.getMangasFromPage(genre, 1);
            const rest = await inParallel(
                pagesFrom(2, first.pages),
                (page) => this.getMangasFromPage(genre, page),
                { concurrency: 4, perSecond: 8, wait: (ms) => this.wait(ms) },
            );
            [first, ...rest]
                .flatMap((result) => result.mangas)
                .filter((manga) => !mangas.has(manga.id))
                .forEach((manga) => mangas.set(manga.id, manga));
        }
        return [...mangas.values()];
    }

    async getMangasFromPage(genre, page) {
        const uri = new URL('/web/next_page/list', this.url);
        uri.searchParams.set('list_type', 'G');
        uri.searchParams.set('result_id', `${genre}`);
        uri.searchParams.set('page_id', `${page}`);
        const { data } = await this.fetchJSON(new Request(uri, this.requestOptions));
        return {
            pages: data.total_page || 1,
            mangas: (data.products || []).map((entry) => ({
                id: `${entry.id}`,
                title: entry.title.trim(),
            })),
        };
    }

    async _getChapters(manga) {
        const episodes = await this.fetchEpisodes(manga);
        const volumes = await this.fetchVolumes(manga);
        // both lists come oldest first
        return [...volumes, ...episodes].reverse();
    }

    async _fetchProductPage(manga, type) {
        const request = new Request(
            `${this.url}/web/product/${manga.id}/episodes?etype=${type}`,
            this.requestOptions,
        );
        const [page] = await this.fetchDOM(request, 'body');
        const name = page.querySelector('.PCM-headTitle_name');
        const strip = (title) =>
            (name ? title.replace(name.textContent.trim(), '').trim() : '') || title;
        return { page, strip };
    }

    async fetchEpisodes(manga) {
        const { page, strip } = await this._fetchProductPage(manga, 'E');
        return [
            ...page.querySelectorAll(
                'ul#js_episodeList li a[data-episode_id], ul.PCM-epList li a[data-episode_id]',
            ),
        ].map((element) => ({
            id: element.dataset.episode_id,
            title: strip(element.querySelector('div.PCM-epList_title h2').textContent.trim()),
        }));
    }

    async fetchVolumes(manga) {
        const { page, strip } = await this._fetchProductPage(manga, 'V');
        // the button that opens the volume: read, free, trial, buy (Keiyoushi and HaruNeko)
        const buttons = [
            'PCM-prdVol_readBtn',
            'PCM-prdVol_freeBtn',
            'PCM-prdVol_trialBtn',
            'PCM-prdVol_buyBtn',
        ];
        return [...page.querySelectorAll('ul#js_volumeList li, ul.PCM-volList li')]
            .map((element) => {
                const button =
                    buttons
                        .map((name) => element.querySelector(`.${name}[data-episode_id]`))
                        .find(Boolean) || element.querySelector('[data-episode_id]');
                const title = element.querySelector('div.PCM-prdVol_title h2');
                return button && title
                    ? { id: button.dataset.episode_id, title: strip(title.textContent.trim()) }
                    : undefined;
            })
            .filter(Boolean);
    }

    async _getPages(chapter) {
        const request = new Request(
            `${this.url}${this.viewer}${chapter.manga.id}/${chapter.id}`,
            this.requestOptions,
        );
        const response = await fetch(request);
        const pdata = response.ok ? this._pdataOf(await response.text()) : undefined;
        const images = pdata
            ? (pdata.img || pdata.contents || pdata.content || []).filter((img) => img.path)
            : [];
        if (!images.length) {
            throw new Error(
                `The chapter '${chapter.title}' is neither public, nor purchased: log in on the website and buy it to read it!`,
            );
        }
        return images.map((img) => {
            const url = img.path.startsWith('http') ? img.path : 'https:' + img.path;
            return this.createConnectorURI({
                url,
                key: pdata.isScrambled ? this._seedOf(url) : null,
            });
        });
    }

    /**
     * The page data of the viewer: `__NEXT_DATA__` of a Next.js viewer (PiccomaFR), else the `_pdata_` object literal.
     */
    _pdataOf(html) {
        const next = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
        if (next) {
            const viewer = JSON.parse(next[1]).props.pageProps.initialState.viewer;
            return viewer && viewer.pData;
        }
        const start = html.indexOf('var _pdata_ =');
        if (start < 0) {
            return undefined;
        }
        let literal = html.slice(start + 'var _pdata_ ='.length);
        const ends = [literal.indexOf('var _rcm_'), literal.indexOf('</script>')].filter(
            (index) => index >= 0,
        );
        if (ends.length) {
            literal = literal.slice(0, Math.min(...ends));
        }
        return JSON.parse(
            literal
                .trim()
                .replace(/;$/, '')
                .replace(TITLE_REGEX, '')
                .replace(UNQUOTED_KEY_REGEX, '$1"$2":')
                .replace(/'/g, '"')
                .replace(TRAILING_COMMA_REGEX, '$1'),
        );
    }

    /**
     * The seed of a scrambled image (Keiyoushi: extractSeed, dd): the checksum (`q` of PiccomaFR, else the folder of
     * the image) rotated by the digit sum of `expires`, with the bits of SEED_MASK flipped.
     */
    _seedOf(url) {
        const uri = new URL(url);
        const checksum = uri.searchParams.get('q') || uri.pathname.split('/').slice(-2)[0];
        const sum = (uri.searchParams.get('expires') || '')
            .split('')
            .reduce((total, digit) => total + parseInt(digit), 0);
        const residual = sum % checksum.length;
        const rotated =
            checksum.slice(checksum.length - residual) +
            checksum.slice(0, checksum.length - residual);
        return rotated
            .split('')
            .map((character, index) =>
                (SEED_MASK >> index) & 1
                    ? String.fromCharCode(character.charCodeAt(0) ^ 1)
                    : character,
            )
            .join('');
    }

    async _handleConnectorURI(payload) {
        const response = await fetch(new Request(payload.url, this.requestOptions));
        const blob = await response.blob();
        if (!payload.key) {
            const data = await this._blobToBuffer(blob);
            this._applyRealMime(data);
            return data;
        }
        const image = await createImageBitmap(blob);
        const canvas = this._unscramble(image, TILE_SIZE, payload.key);
        return this._blobToBuffer(await this._canvasToBlob(canvas));
    }

    async _canvasToBlob(canvas) {
        return new Promise((resolve) => {
            canvas.toBlob(
                (data) => {
                    resolve(data);
                },
                Engine.Settings.recompressionFormat.value,
                parseFloat(Engine.Settings.recompressionQuality.value) / 100,
            );
        });
    }

    /**
     * Put the tiles back (Keiyoushi: unscrambleImg): the tiles of the same size are shuffled among themselves, every
     * group with a new generator of the seed.
     */
    _unscramble(image, tileSize, seed) {
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        const columns = Math.ceil(image.width / tileSize);
        const rows = Math.ceil(image.height / tileSize);
        const groups = new Map();
        for (let index = 0; index < columns * rows; index++) {
            const x = (index % columns) * tileSize;
            const y = Math.floor(index / columns) * tileSize;
            const width = Math.min(tileSize, image.width - x);
            const height = Math.min(tileSize, image.height - y);
            const key = `${width},${height}`;
            if (!groups.has(key)) {
                groups.set(key, { width, height, tiles: [] });
            }
            groups.get(key).tiles.push({ x, y });
        }
        for (const { width, height, tiles } of groups.values()) {
            const shuffled = _shuffleSeed_(tiles, seed);
            tiles.forEach((target, index) => {
                const source = shuffled[index];
                context.drawImage(
                    image,
                    source.x,
                    source.y,
                    width,
                    height,
                    target.x,
                    target.y,
                    width,
                    height,
                );
            });
        }
        return canvas;
    }
}

// from https://github.com/webcaetano/shuffle-seed
function _shuffleSeed_(arr, seed) {
    const size = arr.length;
    const rng = _seedrandom_(seed);
    const resp = [];
    const keys = [];
    for (let i = 0; i < size; i++) keys.push(i);
    for (let i = 0; i < size; i++) {
        const r = Math.floor(rng() * keys.length);
        const g = keys[r];
        keys.splice(r, 1);
        resp.push(arr[g]);
    }
    return resp;
}

// from https://github.com/davidbau/seedrandom
var width = 256,
    chunks = 6,
    digits = 52,
    startdenom = Math.pow(width, chunks),
    significance = Math.pow(2, digits),
    overflow = significance * 2,
    mask = width - 1;

function _seedrandom_(seed) {
    var key = [];
    mixkey(seed, key);
    var arc4 = new ARC4(key);
    var prng = function () {
        var n = arc4.g(chunks),
            d = startdenom,
            x = 0;
        while (n < significance) {
            n = (n + x) * width;
            d *= width;
            x = arc4.g(1);
        }
        while (n >= overflow) {
            n /= 2;
            d /= 2;
            x >>>= 1;
        }
        return (n + x) / d;
    };
    return prng;
}

function ARC4(key) {
    var t,
        keylen = key.length,
        me = this,
        i = 0,
        j = (me.i = me.j = 0),
        s = (me.S = []);

    if (!keylen) {
        key = [keylen++];
    }

    while (i < width) {
        s[i] = i++;
    }
    for (i = 0; i < width; i++) {
        s[i] = s[(j = mask & (j + key[i % keylen] + (t = s[i])))];
        s[j] = t;
    }

    (me.g = function (count) {
        var t,
            r = 0,
            i = me.i,
            j = me.j,
            s = me.S;
        while (count--) {
            t = s[(i = mask & (i + 1))];
            r = r * width + s[mask & ((s[i] = s[(j = mask & (j + t))]) + (s[j] = t))];
        }
        me.i = i;
        me.j = j;
        return r;
    })(width);
}

function mixkey(seed, key) {
    var stringseed = seed + '',
        smear,
        j = 0;
    while (j < stringseed.length) {
        key[mask & j] = mask & ((smear ^= key[mask & j] * 19) + stringseed.charCodeAt(j++));
    }
    return String.fromCharCode.apply(0, key);
}

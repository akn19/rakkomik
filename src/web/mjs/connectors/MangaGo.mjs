import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import {
    aesCbcDecrypt,
    aesCbcEncrypt,
    base64ToBytes,
    bytesToUtf8,
    hexToBytes,
} from '../engine/Crypto.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

const IMG_SRCS = /var imgsrcs\s*=\s*['"]([a-zA-Z0-9+=/]+)['"]/;
const TOTAL_PAGES = /total_pages\s*=\s*(\d+)/;
const KEY_LOCATION = /str\.charAt\(\s*(\d+)\s*\)/g;
const COLUMNS = /var\s*widthnum\s*=\s*heightnum\s*=\s*(\d+);/;
const HEX_VARIABLE = /var\s+(key|iv)\s*=\s*CryptoJS\.enc\.Hex\.parse\("([0-9a-zA-Z]+)"\)/g;
// the lines of the function that draws a scrambled image which are about the canvas, not about its key
const CANVAS_LINES = [
    'jQuery',
    'document',
    'getContext',
    'toDataURL',
    'getImageData',
    'width',
    'height',
];

/**
 * The script of the reader (chapter.js) is obfuscated with sojson v4: the code is a list of character codes between
 * letters, after a fixed head and before a fixed tail.
 * @param {string} script
 * @returns {string}
 */
export function decodeSoJsonV4(script) {
    if (!script.startsWith("['sojson.v4']")) {
        throw new Error('The script of the reader is not obfuscated with sojson v4!');
    }
    return script
        .slice(240, script.length - 59)
        .split(/[a-zA-Z]+/)
        .map((code) => String.fromCharCode(parseInt(code, 10)))
        .join('');
}

/**
 * The list of the images is scrambled: digits at the places that the reader script reads (`str.charAt(<n>)`) are the
 * keys, they are taken out and the characters are swapped back with them.
 * @param {string} list
 * @param {string} script the decoded reader script
 * @returns {string}
 */
export function unscrambleImageList(list, script) {
    const locations = [
        ...new Set([...script.matchAll(KEY_LOCATION)].map((match) => parseInt(match[1], 10))),
    ];
    const keys = locations.map((location) => list[location]);
    // a key that is no digit: the list is not scrambled
    if (keys.some((key) => !/^\d$/.test(key || ''))) {
        return list;
    }
    let result = list;
    locations.forEach((location, index) => {
        result = result.slice(0, location - index) + result.slice(location - index + 1);
    });
    const characters = [...result];
    [...keys].reverse().forEach((digit) => {
        const key = parseInt(digit, 10);
        for (let index = characters.length - 1; index >= key; index--) {
            if (index % 2 !== 0) {
                [characters[index - key], characters[index]] = [
                    characters[index],
                    characters[index - key],
                ];
            }
        }
    });
    return characters.join('');
}

/**
 * AES-CBC with zero padding (as the website encrypts the list of the images): WebCrypto only knows PKCS#7, so a block
 * that decrypts to a full block of padding is added, then the zero bytes are cut off.
 */
async function aesCbcDecryptZeroPadding(cipher, key, iv) {
    const padding = await aesCbcEncrypt(new Uint8Array(0), key, cipher.slice(cipher.length - 16));
    const plain = await aesCbcDecrypt(
        new Uint8Array([...cipher, ...padding.slice(0, 16)]),
        key,
        iv,
    );
    let end = plain.length;
    while (end > 0 && plain[end - 1] === 0) {
        end--;
    }
    return plain.slice(0, end);
}

/**
 * The website as the extension of Keiyoushi reads it: the genre "all" lists the series, the page of a series its
 * chapters, and the page of a chapter the encrypted list of its images (`imgsrcs`), with the key in the obfuscated
 * reader script (chapter.js). A chapter page holds a batch of the images, the others are on the pages of the batches
 * (`#curl`). Images on `cspiclink` hosts are scrambled in tiles, the key of an image comes from the reader script.
 */
export default class MangaGo extends Connector {
    constructor() {
        super();
        super.id = 'mangago';
        super.label = 'MangaGo';
        this.tags = ['manga', 'english'];
        this.url = 'https://www.mangago.me';
        this.requestOptions.headers.set('x-cookie', '_m_superu=1');
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    // nothing to prepare: an anti-bot check is completed by the requests themselves
    async _initializeConnector() {}

    // a page of the website, and the address it ended up at
    async _fetchPage(uri) {
        const request = new Request(uri, this.requestOptions);
        const response = await this._countedFetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${request.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        return {
            dom: this.createDOM(await response.text()),
            location: new URL(response.url || request.url),
        };
    }

    async _getMangaFromURI(uri) {
        // a series (/read-manga/<slug>/) or one of its chapters (/read-manga/<slug>/...)
        const id = `/read-manga/${uri.pathname.split('/')[2]}/`;
        const [title] = await this.fetchDOM(
            new Request(new URL(id, this.url), this.requestOptions),
            '.w-title h1',
        );
        return new Manga(this, id, title.textContent.trim());
    }

    async _getMangas() {
        const pages = [await this._getListPage(1)];
        // the pages up to the highest one that the last page read links (the pager may not link the last page at once)
        for (
            let last = this._lastListPage(pages[0]);
            last > pages.length;
            last = this._lastListPage(pages.at(-1))
        ) {
            // the website allows a request in a second
            const more = await inParallel(
                pagesFrom(pages.length + 1, last),
                (page) => this._getListPage(page),
                {
                    concurrency: 2,
                    perSecond: 1,
                    wait: (ms) => this.wait(ms),
                },
            );
            pages.push(...more);
        }
        const mangas = new Map();
        pages
            .flatMap((dom) => [
                ...dom.querySelectorAll(
                    '.updatesli .thm-effect[title], .pic_list > li .thm-effect[title]',
                ),
            ])
            .forEach((link) => {
                const id = this.getRootRelativeOrAbsoluteLink(link, this.url);
                mangas.set(id, { id, title: link.title.trim() });
            });
        return [...mangas.values()];
    }

    // the highest page of the list that a page links
    _lastListPage(dom) {
        return Math.max(
            1,
            ...[...dom.querySelectorAll('a[href*="/genre/all/"]')].map(
                (link) =>
                    parseInt(
                        (link.getAttribute('href').match(/\/genre\/all\/(\d+)/) || [])[1],
                        10,
                    ) || 0,
            ),
        );
    }

    async _getListPage(page) {
        // sorted by the date the series were added: the order changes the least while the list is read
        const uri = new URL(`/genre/all/${page}/`, this.url);
        uri.searchParams.set('f', '1');
        uri.searchParams.set('o', '1');
        uri.searchParams.set('sortby', 'create_date');
        uri.searchParams.set('e', '');
        return this.fetchDOM(new Request(uri, this.requestOptions), undefined, 3);
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const rows = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            'table#raws_table > tbody > tr, table#chapter_table > tbody > tr, table.uk-table > tbody > tr',
        );
        return rows.flatMap((row) => {
            const link = row.querySelector('a.chico');
            const name = link && link.textContent.trim();
            // the raw scans are left out (as the extension of Keiyoushi does by default)
            if (!name || link.getAttribute('href').includes('/raw/')) {
                return [];
            }
            const group = row.querySelector('td.no a, td.uk-table-shrink a');
            return [
                {
                    id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                    title:
                        name +
                        (group && group.textContent.trim() ? ` [${group.textContent.trim()}]` : ''),
                    language: '',
                },
            ];
        });
    }

    async _getPages(chapter) {
        const { dom, location } = await this._fetchPage(new URL(chapter.id, this.url));
        const images = await this._getImages(dom, location);
        const scripts = [...dom.querySelectorAll('script')]
            .map((script) => script.textContent)
            .join('\n');
        const total = parseInt((scripts.match(TOTAL_PAGES) || [])[1], 10) || 0;
        const curl = dom.querySelector('input#curl');
        const template = curl && curl.getAttribute('value');
        const batchSize = images.list.filter(Boolean).length;

        // the images that are not on this page are on the page of their batch
        const batches = new Map();
        for (
            let index = 0;
            index < total && template && template.includes('{page}') && batchSize;
            index++
        ) {
            if (!images.list[index]) {
                const start = Math.floor(index / batchSize) * batchSize + 1;
                if (!batches.has(start)) {
                    const link = new URL(
                        template.replace(/^\/+/, '').replace('{page}', start),
                        this._readerPrefix(location, template),
                    );
                    const batch = await this._fetchPage(link);
                    batches.set(start, await this._getImages(batch.dom, batch.location));
                }
                images.list[index] = batches.get(start).list[index] || '';
            }
        }
        const keys = Object.assign(
            {},
            images.keys,
            ...[...batches.values()].map((batch) => batch.keys),
        );
        return images.list.filter(Boolean).map((link) => {
            const uri = new URL(link, location);
            // image hosts with an underscore (iweb_12) fail the TLS handshake
            if (uri.hostname.includes('_')) {
                uri.protocol = 'http:';
            }
            return keys[link]
                ? this.createConnectorURI({ url: uri.href, ...keys[link] })
                : uri.href;
        });
    }

    // the address that the template of the batch pages (#curl) is relative to
    _readerPrefix(location, template) {
        const segment = template.replace(/^\/+/, '').split('/')[0];
        const segments = location.pathname.split('/').filter(Boolean);
        const website = new URL(this.url).hostname.replace(/^www\./, '');
        if (location.hostname.replace(/^www\./, '') === website) {
            if (segments.length > 3 && segments[0] === 'read-manga' && segments[2] === segment) {
                return new URL(`/read-manga/${segments[1]}/`, this.url);
            }
        } else if (segments[0] === segment) {
            return new URL('/', location.origin);
        }
        throw new Error(`Unexpected address of a chapter: ${location.href}`);
    }

    /**
     * The images of a chapter page (by their index in the chapter, empty for the images of other batches) and the keys
     * of the scrambled ones.
     */
    async _getImages(dom, location) {
        const scripts = [...dom.querySelectorAll('script')].map((script) => script.textContent);
        const encrypted = scripts.map((script) => (script.match(IMG_SRCS) || [])[1]).find(Boolean);
        const reader = dom.querySelector('script[src*="chapter.js"]');
        if (!encrypted || !reader) {
            return { list: [], keys: {} };
        }
        const request = new Request(
            new URL(reader.getAttribute('src'), location),
            this.requestOptions,
        );
        request.headers.set('accept', '*/*');
        const response = await this._countedFetch(request);
        const script = decodeSoJsonV4(await response.text());

        const hex = (name) =>
            ([...script.matchAll(HEX_VARIABLE)].find((match) => match[1] === name) || [])[2] || '';
        const plain = await aesCbcDecryptZeroPadding(
            base64ToBytes(encrypted),
            hexToBytes(hex('key')),
            hexToBytes(hex('iv')),
        );
        const list = unscrambleImageList(bytesToUtf8(plain), script).split(',');

        const scrambled = list.filter((link) => link.includes('cspiclink'));
        const keys = {};
        if (scrambled.length > 0) {
            const columns = parseInt((script.match(COLUMNS) || [])[1], 10);
            const descrambling = await this._descramblingKeys(script, scrambled);
            scrambled.forEach((link, index) => {
                keys[link] = { key: descrambling[index], columns };
            });
        }
        return { list, keys };
    }

    /**
     * The keys of scrambled images, from the part of the reader script that computes them (as the extension of Keiyoushi
     * evaluates it in QuickJS). The code of the website runs in a worker: no access to the application, and it is
     * stopped when it does not answer in time.
     * @param {string} script the decoded reader script
     * @param {string[]} links
     * @returns {Promise<string[]>}
     */
    async _descramblingKeys(script, links) {
        const start = 'var renImg = function(img,width,height,id){';
        if (!script.includes(start)) {
            throw new Error('The reader script holds no keys for the scrambled images!');
        }
        const body = script
            .split(start)[1]
            .split('key = key.split(')[0]
            .split('\n')
            .filter((line) => !CANVAS_LINES.some((word) => line.includes(word)))
            .join('\n')
            .replace(/img\.src/g, 'url');
        const source = `
            function replacePos(strObj, pos, replacetext) {
                return strObj.substr(0, pos) + replacetext + strObj.substring(pos + 1, strObj.length);
            }
            function getDescramblingKey(url) {
                ${body};
                return key;
            }
            onmessage = (event) => postMessage(event.data.map((url) => String(getDescramblingKey(url))));
        `;
        const link = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        const worker = new Worker(link);
        try {
            return await new Promise((resolve, reject) => {
                const timer = setTimeout(
                    () => reject(new Error('The keys of the scrambled images took too long!')),
                    10000,
                );
                worker.onmessage = (event) => {
                    clearTimeout(timer);
                    resolve(event.data);
                };
                worker.onerror = (event) => {
                    clearTimeout(timer);
                    reject(new Error(`The keys of the scrambled images failed: ${event.message}`));
                };
                worker.postMessage(links);
            });
        } finally {
            worker.terminate();
            URL.revokeObjectURL(link);
        }
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        const response = await fetch(request);
        const image = await createImageBitmap(await response.blob());
        const columns = payload.columns;
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        const width = Math.floor(image.width / columns);
        const height = Math.floor(image.height / columns);
        const key = payload.key.split('a');
        // the tile at an index goes to the place that the key names
        for (let index = 0; index < columns * columns; index++) {
            const target = parseInt(key[index], 10) || 0;
            const sourceX = (index % columns) * width;
            const sourceY = Math.floor(index / columns) * height;
            const targetX = (target % columns) * width;
            const targetY = Math.floor(target / columns) * height;
            context.drawImage(
                image,
                sourceX,
                sourceY,
                width,
                height,
                targetX,
                targetY,
                width,
                height,
            );
        }
        const blob = await new Promise((resolve) =>
            canvas.toBlob(
                resolve,
                Engine.Settings.recompressionFormat.value,
                parseFloat(Engine.Settings.recompressionQuality.value) / 100,
            ),
        );
        const data = await this._blobToBuffer(blob);
        this._applyRealMime(data);
        return data;
    }
}

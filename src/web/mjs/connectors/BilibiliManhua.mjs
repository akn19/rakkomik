import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes, bytesToBase64, bytesToUtf8, utf8ToBytes } from '../engine/Crypto.mjs';

/*
 * Bilibili Manhua, as the BILIBILI MANGA extension of Keiyoushi reads it (src/zh/bilibilimanga, 2026-12): the twirp
 * API of the web reader, whose methods for a manga, the images of a chapter and the token of an image
 * - are signed (`ultra_sign`, a port of the reader's wasm) and answer encrypted (`bytesData`, AES-192-CBC with a key
 *   from the buvid3 cookie and the id of the request),
 * - name the browser by a fingerprint (`m2`) and the public key of the reader (`m1`): the server encrypts the head of
 *   every image for that key (P-256 ECDH, see decryptImage).
 * Chromium has no AES-192 in WebCrypto, so that one is done here (aes192CbcDecrypt). Chapters that have to be bought
 * are left out; a bought one is readable once the login of the website is done.
 */

const DATA_SN = '1E74C20E5720FBF3BB351965D7A9DFC1';

// ---------------------------------------------------------------------------
// ultra_sign: three hashes (query, body, masked body) feed a 29-byte seed, two hashes of the seed give 48 characters,
// and the 11 hex digits of the time overwrite fixed positions of them
// ---------------------------------------------------------------------------

const SIGNED_QUERY = 'a810devicepcnov27platformweb';
const RC4_KEY = [1, 3, 7];
const ALPHABET_EVEN_TS = 'UalVqQk8T7+5oJxC6MzIniWDrc3XERGN/wdLyp90mf2tHuvsgeSjZbBF1KAOPhY4';
const ALPHABET_ODD_TS = 'zI3XZb8T7+5opF1KJxUaBqQk90mf6MlVCEceSjAOPhY42RGN/wdLytHuvsgniWDr';
const SIGN_ALPHABET = 'br5NH9CxpvJzmEt3OqoF7jgWMIZ2UnASfc8K6XaLYylT1eVBGh4sdQkDwRP0ui';
const HASH_ALPHABET = [...'0123456789abcdef'].map(
    (digit) => SIGN_ALPHABET[digit.charCodeAt(0) % 62],
);
const TS_POSITIONS = [41, 37, 23, 29, 13, 19, 5, 47, 7, 11, 17];

const rotateLeft = (value, bits) => (value << bits) | (value >>> (32 - bits));
// bitwise "if selector then x else y"
const choose = (selector, x, y) => (selector & x) | (~selector & y);

function concat(...parts) {
    const bytes = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
    parts.reduce((offset, part) => (bytes.set(part, offset), offset + part.length), 0);
    return bytes;
}

/**
 * A 128-bit hash of the reader: MD-style padding, then one ARX round per little-endian word; the four state words come
 * out as 32 characters, one per nibble.
 */
export function ultraHash(input) {
    const bytes = typeof input === 'string' ? utf8ToBytes(input) : input;
    const size = (Math.floor((bytes.length + 9) / 64) + 1) * 64;
    const padded = new Uint8Array(size);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    for (
        let index = 0, bits = bytes.length * 8;
        index < 8;
        index++, bits = Math.floor(bits / 256)
    ) {
        padded[size - 8 + index] = bits % 256;
    }
    const view = new DataView(padded.buffer);
    let a = 0xdeadbeef | 0;
    let b = 0x12345678;
    let c = 0xabcdef01 | 0;
    let d = 0xfeedcafe | 0;
    for (let offset = 0; offset < size; offset += 4) {
        const word = view.getInt32(offset, true);
        const t1 = (choose(b, a, d) + c + word) | 0;
        const t2 = (word + b + (t1 ^ a ^ d)) | 0;
        const t3 = (a + word + choose(t2, t1, d)) | 0;
        d = rotateLeft((word + d + (t2 ^ t1 ^ t3)) | 0, 11);
        a = rotateLeft(t3, 3);
        c = rotateLeft(t1, 5);
        b = rotateLeft(t2, 7);
    }
    let hash = '';
    for (const word of [c, b, a, d]) {
        for (let shift = 28; shift >= 0; shift -= 4) {
            hash += HASH_ALPHABET[(word >>> shift) & 15];
        }
    }
    return hash;
}

// RC4 with two changes: the key schedule XORs S[i] with i after each swap, and the output reads S[S[i] + S[j] + 1]
function keystream(length) {
    const s = Array.from({ length: 256 }, (_, index) => index);
    for (let i = 0, j = 0; i < 256; i++) {
        j = (j + RC4_KEY[i % RC4_KEY.length] + s[i]) & 255;
        const swapped = s[j];
        s[j] = s[i];
        s[i] = swapped ^ i;
    }
    const stream = new Uint8Array(length);
    for (let k = 0, i = 0, j = 0; k < length; k++) {
        i = (i + 1) & 255;
        j = (j + s[i]) & 255;
        const swapped = s[i];
        s[i] = s[j];
        s[j] = swapped;
        stream[k] = s[(s[i] + s[j] + 1) & 255];
    }
    return stream;
}

// the body XORed with the keystream, then base64 over the alphabet: the last group is encoded in full from zero bytes,
// and one '=' per padding byte is appended after it
function maskBody(body, alphabet) {
    const padding = (3 - (body.length % 3)) % 3;
    const stream = keystream(body.length);
    const bytes = new Uint8Array(body.length + padding);
    body.forEach((byte, index) => (bytes[index] = byte ^ stream[index]));
    let masked = '';
    for (let index = 0; index < bytes.length; index += 3) {
        const group = (bytes[index] << 16) | (bytes[index + 1] << 8) | bytes[index + 2];
        for (let shift = 18; shift >= 0; shift -= 6) {
            masked += alphabet[(group >>> shift) & 63];
        }
    }
    return masked + '='.repeat(padding);
}

/**
 * The `ultra_sign` of a request with the given body at the given time [ms].
 */
export function ultraSign(body, ts) {
    const queryHash = ultraHash(SIGNED_QUERY + ts.toString(16));
    const bodyHash = ultraHash(body + Math.floor(ts / 128).toString(2));
    const maskedBodyHash = ultraHash(
        maskBody(utf8ToBytes(body), ts % 2 === 0 ? ALPHABET_EVEN_TS : ALPHABET_ODD_TS),
    );
    const tsByte = (shift) => Math.floor(ts / 2 ** shift) % 256;
    const char = (text, index) => text.charCodeAt(index);
    // the fixed layout of the wasm: constants, single bytes of ts and single characters of the three hashes
    const seed = Uint8Array.from([
        1,
        tsByte(23),
        0,
        0,
        0,
        2,
        char(bodyHash, 11),
        0,
        0,
        5,
        0,
        0,
        tsByte(24),
        7,
        tsByte(15),
        7,
        2,
        char(maskedBodyHash, 19),
        char(queryHash, 23),
        tsByte(8),
        1,
        1,
        0,
        6,
        5,
        0,
        4,
        char(bodyHash, 7),
        tsByte(31),
    ]);
    const first = ultraHash(concat(seed, [char(queryHash, 7), char(bodyHash, 29)]));
    const second = ultraHash(concat(seed, [char(maskedBodyHash, 31)]));
    const sign = [...(first.slice(0, 24) + second.slice(0, 24))];
    const tsHex = ts.toString(16).padStart(TS_POSITIONS.length, '0');
    TS_POSITIONS.forEach((position, index) => (sign[position] = tsHex[index]));
    return sign.join('');
}

// ---------------------------------------------------------------------------
// AES-192-CBC decryption (the answers of the signed methods), which WebCrypto of Chromium does not do
// ---------------------------------------------------------------------------

const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
const xtime = (byte) => ((byte << 1) ^ (byte & 0x80 ? 0x1b : 0)) & 0xff;
const multiply = (a, b) => {
    let product = 0;
    for (; b; b >>= 1, a = xtime(a)) {
        product ^= b & 1 ? a : 0;
    }
    return product;
};
(() => {
    const rotate = (byte, bits) => ((byte << bits) | (byte >>> (8 - bits))) & 0xff;
    let p = 1;
    let q = 1;
    // p runs through the powers of 3, q through those of its inverse
    do {
        p = p ^ xtime(p);
        q ^= q << 1;
        q ^= q << 2;
        q ^= q << 4;
        q &= 0xff;
        if (q & 0x80) {
            q ^= 0x09;
        }
        const value = q ^ rotate(q, 1) ^ rotate(q, 2) ^ rotate(q, 3) ^ rotate(q, 4) ^ 0x63;
        SBOX[p] = value;
        INV_SBOX[value] = p;
    } while (p !== 1);
    SBOX[0] = 0x63;
    INV_SBOX[0x63] = 0;
})();

function expandKey(key) {
    const nk = key.length / 4;
    const total = 4 * (nk + 7);
    const words = new Uint8Array(total * 4);
    words.set(key);
    for (let i = nk, rcon = 1; i < total; i++) {
        let t = words.slice((i - 1) * 4, i * 4);
        if (i % nk === 0) {
            t = [SBOX[t[1]] ^ rcon, SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]];
            rcon = xtime(rcon);
        } else if (nk > 6 && i % nk === 4) {
            t = t.map((byte) => SBOX[byte]);
        }
        for (let j = 0; j < 4; j++) {
            words[i * 4 + j] = words[(i - nk) * 4 + j] ^ t[j];
        }
    }
    return words;
}

function decryptBlock(block, words, rounds) {
    let state = Uint8Array.from(block);
    const addRoundKey = (round) => state.forEach((_, i) => (state[i] ^= words[round * 16 + i]));
    const inverseShiftSub = () => {
        const shifted = new Uint8Array(16);
        for (let column = 0; column < 4; column++) {
            for (let row = 0; row < 4; row++) {
                shifted[row + 4 * column] = INV_SBOX[state[row + 4 * ((column - row + 4) % 4)]];
            }
        }
        state = shifted;
    };
    addRoundKey(rounds);
    for (let round = rounds - 1; round > 0; round--) {
        inverseShiftSub();
        addRoundKey(round);
        for (let column = 0; column < 16; column += 4) {
            const [a0, a1, a2, a3] = state.slice(column, column + 4);
            state[column] =
                multiply(a0, 14) ^ multiply(a1, 11) ^ multiply(a2, 13) ^ multiply(a3, 9);
            state[column + 1] =
                multiply(a0, 9) ^ multiply(a1, 14) ^ multiply(a2, 11) ^ multiply(a3, 13);
            state[column + 2] =
                multiply(a0, 13) ^ multiply(a1, 9) ^ multiply(a2, 14) ^ multiply(a3, 11);
            state[column + 3] =
                multiply(a0, 11) ^ multiply(a1, 13) ^ multiply(a2, 9) ^ multiply(a3, 14);
        }
    }
    inverseShiftSub();
    addRoundKey(0);
    return state;
}

/**
 * AES-CBC decryption with PKCS#7 padding, for any key size.
 */
export function aes192CbcDecrypt(cipher, key, iv) {
    const words = expandKey(key);
    const rounds = key.length / 4 + 6;
    const plain = new Uint8Array(cipher.length);
    for (let offset = 0, previous = iv; offset < cipher.length; offset += 16) {
        const block = cipher.subarray(offset, offset + 16);
        decryptBlock(block, words, rounds).forEach(
            (byte, index) => (plain[offset + index] = byte ^ previous[index]),
        );
        previous = block;
    }
    return plain.subarray(0, plain.length - (plain[plain.length - 1] || 0));
}

/**
 * The JSON of `bytesData`: the key is every other byte of buvid3 (up to 18), "web" and the last 3 bytes of the id of
 * the request, padded to 24 bytes with '='; the IV is the first 16 bytes of the key.
 */
export function decryptBytesData(data, buvid3, idField) {
    const buvid = utf8ToBytes(buvid3)
        .filter((_, index) => index % 2 === 0)
        .slice(0, 18);
    const key = new Uint8Array(24).fill('='.charCodeAt(0));
    key.set(concat(buvid, utf8ToBytes('web'), utf8ToBytes(idField).slice(-3)));
    return bytesToUtf8(aes192CbcDecrypt(data, key, key.slice(0, 16)));
}

// ---------------------------------------------------------------------------
// m2: the fingerprint of the reader; the hardware fields are common values, picked once, not those of this computer
// ---------------------------------------------------------------------------

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const M2_ALPHABET = 'ZBCDe0WGH1IJ9Kl3MNo2PQRstuVF+/=XY5Aab4cdEfghij6kLmnOpq7rSTU8vwxyz';
const pick = (values) => values[Math.floor(Math.random() * values.length)];

function fingerprint() {
    const userAgent = navigator.userAgent;
    const chrome = userAgent.includes('Chrome/');
    const [width, height] = pick([
        [1920, 1080],
        [1536, 864],
        [1366, 768],
        [2560, 1440],
        [1440, 900],
        [1280, 720],
        [1680, 1050],
    ]);
    const platform = userAgent.includes('Windows')
        ? 'Win32'
        : userAgent.includes('Macintosh')
          ? 'MacIntel'
          : 'Linux x86_64';
    const fields = [
        userAgent,
        (navigator.languages || []).join(',') || 'en-US,en',
        `x${width}y${height}c24p24`,
        chrome ? pick(['4', '8', '8', '8']) : '#',
        pick(['4', '8', '8', '12', '16']),
        chrome ? 'Google Inc.' : '#',
        platform,
        '#',
        '#',
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        String(Math.random() < 0.2),
        'false',
        '#',
        `${width}x${height - 80 - Math.floor(Math.random() * 50)}`,
        'false',
        '#',
        '#',
        '2',
        '0',
        '0',
        '0',
    ];
    const json = JSON.stringify({
        bilibili_0: 1,
        bilibili_16: 'Error|at g|at encodeM2Sync|at Object.generate',
        bilibili_17: fields.join('|'),
        bilibili_18:
            'C.de.1|C.ga.1|C.pa.1|C.ca.1|H.cm.1|H.tb.1|H.tL.1|H.tn.1|H.gt.1|O.tp.1|O.tb.1|O.cm.1|O.gt.1|O.de.1|O.ga.1|O.pa.1|O.ca.1|W.rs.1|W.gr.1|W.gn.1|W2.rs.1|W2.gr.1|W2.gn.1|U.cL.1|U.rL.1|w.Bb.1|H.ss.1|H.sg.1',
        bilibili_19: 'r|v',
    });
    // base64 over the reader's own alphabet, with 'z' for padding ('=' is a data symbol there)
    return [...bytesToBase64(utf8ToBytes(json))]
        .map((char) => (char === '=' ? 'z' : M2_ALPHABET[BASE64_ALPHABET.indexOf(char)]))
        .join('');
}

// ---------------------------------------------------------------------------
// The images that ImageToken hands out with a `cpx` parameter: one mode byte, then the image with 69 bytes inserted at
// positions seeded by the `ts` of the address; marker bytes 4..68 hold the server's P-256 public key. The head of the
// image is AES encrypted with the ECDH secret of that key and the reader's (m1), the IV taken from `cpx`.
// ---------------------------------------------------------------------------

const MARKER_COUNT = 69;
const MODES = {
    3: { name: 'AES-CTR', ivOffset: 25, encryptedLength: 25600 },
    6: { name: 'AES-CBC', ivOffset: 33, encryptedLength: 21520 },
    7: { name: 'AES-CTR', ivOffset: 25, encryptedLength: 25600 },
    8: { name: 'AES-CTR', ivOffset: 31, encryptedLength: 25600 },
};

// MARKER_COUNT distinct positions below range, ascending, from a 32-bit LCG (Numerical Recipes constants)
function markerPositions(range, seed) {
    let state = Number(BigInt(seed) & 0xffffffffn);
    const positions = new Set();
    while (positions.size < MARKER_COUNT) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        positions.add(Math.floor((state / 4294967296) * range));
    }
    return [...positions].sort((a, b) => a - b);
}

export async function decryptImage(encrypted, cpx, ts, privateKey) {
    const imageLength = encrypted.length - 1 - MARKER_COUNT;
    if (imageLength <= MARKER_COUNT) {
        throw new Error('The image is too short to be decrypted!');
    }
    const mode = MODES[encrypted[0]];
    if (!mode) {
        throw new Error(`The image is encrypted in an unknown way (${encrypted[0]})!`);
    }
    const body = encrypted.subarray(1);
    const markers = markerPositions(imageLength, ts - imageLength - MARKER_COUNT);
    const serverKey = Uint8Array.from({ length: 65 }, (_, index) => body[markers[4 + index]]);
    const parts = [];
    let start = 0;
    for (const marker of markers) {
        parts.push(body.subarray(start, marker));
        start = marker + 1;
    }
    parts.push(body.subarray(start));
    const image = concat(...parts);

    const algorithm = { name: 'ECDH', namedCurve: 'P-256' };
    const publicKey = await crypto.subtle.importKey('raw', serverKey, algorithm, false, []);
    const secret = await crypto.subtle.deriveBits(
        { name: 'ECDH', public: publicKey },
        privateKey,
        256,
    );
    const key = await crypto.subtle.importKey('raw', secret, mode.name, false, ['decrypt']);
    const iv = cpx.slice(mode.ivOffset, mode.ivOffset + 16);
    const head = image.subarray(0, Math.min(mode.encryptedLength, imageLength));
    const parameters =
        mode.name === 'AES-CTR'
            ? { name: 'AES-CTR', counter: iv, length: 128 }
            : { name: 'AES-CBC', iv };
    // CBC carries PKCS#7 padding, so its plain head is shorter than the encrypted one
    const plainHead = new Uint8Array(await crypto.subtle.decrypt(parameters, key, head));
    return concat(plainHead, image.subarray(head.length));
}

export default class BilibiliManhua extends Connector {
    constructor() {
        super();
        super.id = 'neteasecomic';
        super.label = 'Bilibili Manhua (Chinese)';
        this.tags = ['manga', 'webtoon', 'chinese'];
        this.url = 'https://manga.bilibili.com';
        this.links = {
            login: 'https://passport.bilibili.com/login',
        };
        this.config = {
            format: {
                label: 'Preferred format',
                description: 'Format of images\nwebp(low)\n jpg(medium)\n png(high))',
                input: 'select',
                options: [
                    { value: 'webp', name: 'webp' },
                    { value: 'jpg', name: 'jpg' },
                    { value: 'png', name: 'png' },
                ],
                value: 'png',
            },
            picquality: {
                label: 'Quality Settings',
                description: 'Choose the prefered quality',
                input: 'select',
                options: [
                    { value: 'veryhigh', name: 'VeryHigh' },
                    { value: 'good', name: 'Good' },
                    { value: 'normal', name: 'Normal' },
                    { value: 'poor', name: 'Poor' },
                    { value: 'verypoor', name: 'VeryPoor' },
                ],
                value: 'good',
            },
            forcepicturesize: {
                label: 'Force max quality (Experimental)',
                description:
                    'Force server to send pictures with maxsize. Override "quality settings"',
                input: 'checkbox',
                value: false,
            },
        };
    }

    // the width to ask for: the width of the picture, at most the one of the chosen quality
    getImageSizeByQuality(width) {
        const ratios = { verypoor: 0.4, poor: 0.5, normal: 0.7, good: 0.85, veryhigh: 1 };
        const widths = { verypoor: 350, poor: 450, normal: 800, good: 1100, veryhigh: 1600 };
        // without the width of a picture (0 or none) Bilibili takes the "good" width, as its reader does
        if (!(width >= 1)) {
            return widths.good;
        }
        const quality = this.config.picquality.value;
        const size =
            Math.floor(width * ratios[quality]) > widths[quality] ? widths[quality] : width;
        return this.config.forcepicturesize.value ? Math.max(size, width) : size;
    }

    // everything comes from the API, the website does not have to be opened
    async _initializeConnector() {}

    // the buvid3 and buvid4 cookies of the reader, asked for once (Keiyoushi)
    _buvid() {
        if (!this.buvid) {
            const request = new Request(
                'https://api.bilibili.com/x/frontend/finger/spi',
                this.requestOptions,
            );
            request.headers.set('x-referer', this.url + '/');
            request.headers.set('x-origin', this.url);
            this.buvid = this.fetchJSON(request)
                .then(({ data }) => ({ buvid3: data.b_3, buvid4: data.b_4 }))
                .catch((error) => {
                    this.buvid = undefined;
                    throw error;
                });
        }
        return this.buvid;
    }

    get m2() {
        this.fingerprint = this.fingerprint || fingerprint();
        return this.fingerprint;
    }

    // the key pair of the reader, whose public key (m1) the images are encrypted for
    _keys() {
        if (!this.keys) {
            this.keys = crypto.subtle
                .generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
                .then(async (pair) => ({
                    privateKey: pair.privateKey,
                    m1: bytesToBase64(
                        new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)),
                    ),
                }));
        }
        return this.keys;
    }

    /**
     * A method of the API; a signed one (with the id field of its body: comic_id, ep_id or urls) answers encrypted.
     * @param {string} from - the page of the reader that asks
     */
    async _twirp(method, body, from, idField) {
        const { buvid3, buvid4 } = await this._buvid();
        const uri = new URL('/twirp/comic.v1.Comic/' + method, this.url);
        uri.searchParams.set('device', 'pc');
        uri.searchParams.set('platform', 'web');
        if (idField !== undefined) {
            uri.searchParams.set('ultra_sign', ultraSign(body, Date.now()));
        }
        uri.searchParams.set('nov', '27');
        uri.searchParams.set('a', '810');
        const request = new Request(uri, { ...this.requestOptions, method: 'POST', body });
        request.headers.set('content-type', 'application/json;charset=UTF-8');
        request.headers.set('x-origin', this.url);
        request.headers.set('x-referer', new URL(from, this.url).href);
        request.headers.set('x-cookie', `buvid3=${buvid3}; buvid4=${buvid4}`);
        if (idField !== undefined) {
            request.headers.set('x-bili-data-sn', DATA_SN);
        }
        const answer = await this.fetchJSON(request);
        if (answer.code !== 0) {
            throw new Error(answer.msg || `Bilibili answered with the error ${answer.code}!`);
        }
        const encrypted = answer.bytesData || answer.bytes_data;
        return encrypted
            ? JSON.parse(decryptBytesData(base64ToBytes(encrypted), buvid3, String(idField)))
            : answer.data;
    }

    async _comicDetail(id) {
        const body = JSON.stringify({ comic_id: parseInt(id) });
        return this._twirp('ComicDetail', body, `/detail/mc${id}`, String(id));
    }

    async _getMangaFromURI(uri) {
        const data = await this._comicDetail(uri.pathname.match(/\/mc(\d+)/)[1]);
        return new Manga(this, data.id, data.title.trim());
    }

    async _getMangas() {
        const mangaList = [];
        // pages can come back short while more follow, the list ends with an empty one (Keiyoushi)
        for (let page = 1, run = true; run; page++) {
            const mangas = await this._getMangasFromPage(page);
            mangaList.push(...mangas);
            run = mangas.length > 0;
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        // -1 (0 for special_tag) is the site's "all"
        const body = JSON.stringify({
            style_id: -1,
            area_id: -1,
            is_finish: -1,
            order: 0,
            special_tag: 0,
            page_num: page,
            page_size: 15,
            is_free: -1,
            m2: this.m2,
        });
        const data = await this._twirp('ClassPage', body, '/classify');
        return (data || []).map((entry) => {
            return {
                id: entry.season_id,
                title: entry.title.trim(),
            };
        });
    }

    async _getChapters(manga) {
        const data = await this._comicDetail(manga.id);
        return data.ep_list
            .filter((entry) => entry.is_in_free || !entry.is_locked)
            .map((entry) => {
                return {
                    id: entry.id,
                    title: (entry.short_title + ' - ' + entry.title).trim(),
                    language: '',
                };
            });
    }

    async _getPages(chapter) {
        const from = `${this.url}/mc${chapter.manga.id}/${chapter.id}`;
        const body = JSON.stringify({ ep_id: parseInt(chapter.id), m2: this.m2 });
        const data = await this._twirp('GetImageIndex', body, from, String(chapter.id));
        // the token of an image expires within minutes: each one is asked for when the image is (Keiyoushi)
        return data.images.map((image) => {
            const width = this.getImageSizeByQuality(image.x);
            const path = `${image.path}@${width}w.${this.config.format.value}`;
            return this.createConnectorURI({ path, from });
        });
    }

    async _handleConnectorURI(payload) {
        const { m1, privateKey } = await this._keys();
        const urls = JSON.stringify([payload.path]);
        const body = JSON.stringify({ urls, m1 });
        const [token] = await this._twirp('ImageToken', body, payload.from, urls);
        const uri = new URL(token.complete_url || token.url + '?token=' + token.token);
        uri.searchParams.append('code', 'DanmakuInfo');
        const request = new Request(uri, this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        const response = await fetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive the image "${uri.href}" (status: ${response.status})`,
            );
        }
        let data = await this._blobToBuffer(await response.blob());
        const cpx = uri.searchParams.get('cpx');
        if (cpx) {
            const ts = parseInt(uri.searchParams.get('ts'), 16);
            data.data = await decryptImage(data.data, base64ToBytes(cpx), ts, privateKey);
        }
        this._applyRealMime(data);
        return data;
    }
}

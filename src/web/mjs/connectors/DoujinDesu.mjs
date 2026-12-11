import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * DoujinDesu (doujin.desu.xxx), as the Doujindesu extension of Keiyoushi reads it (src/id/doujindesu of
 * keiyoushi/extensions-source, 2026-12): everything comes from its API (/api), which wants the secret of the website in a
 * header and answers `{ _enc_resp_: <hex> }`: the bytes are XORed with a key of the hour (made from a salt of the bundle
 * of the website, Decryptor.kt), and the text is URL-encoded JSON. The key of the hour before and after is tried as well.
 */

// the secret and the salt of the bundle of the website (Keiyoushi: APP_SECRET, SALT)
const APP_SECRET = 'dfdf72051dbfdc7d76889ebd31324e74';
const SALT = 'doujindesu-scrapers-cannot-read-this-super-secret-salt-2026-v2';
const HOUR = 3600000;
const LIMIT = 24;

/**
 * The key of an hour since the epoch (Keiyoushi: wH).
 */
export function keyOfHour(hour) {
    let hash = 0;
    for (const character of `${SALT}_${hour}`) {
        hash = ((hash << 5) - hash + character.charCodeAt(0)) | 0;
    }
    let state = hash !== 0 ? Math.abs(hash) : 123456789;
    let key = '';
    for (let index = 0; index < 32; index++) {
        state = (state * 1664525 + 1013904223) % 4294967296;
        key += String.fromCharCode(33 + (state % 93));
    }
    return key;
}

/**
 * The text of an encrypted answer with a key (Keiyoushi: yre, then the URL decoding of URLDecoder).
 */
export function decryptWithKey(hex, key) {
    let carry = 42;
    let text = '';
    for (let index = 0; index * 2 < hex.length; index++) {
        const byte = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
        text += String.fromCharCode(
            (byte ^ key.charCodeAt(index % key.length) ^ (index * 13) ^ carry) & 0xff,
        );
        carry = (carry + byte) % 256;
    }
    return decodeURIComponent(text.replace(/\+/g, ' '));
}

/**
 * The data of an encrypted answer: the key of this hour, of the hour before, or of the hour after.
 */
export function decryptAnswer(hex, now = Date.now()) {
    const hour = Math.floor(now / HOUR);
    for (const candidate of [hour, hour - 1, hour + 1]) {
        try {
            return JSON.parse(decryptWithKey(hex, keyOfHour(candidate)));
        } catch {
            // the next key
        }
    }
    throw new Error(
        'The answer of DoujinDesu could not be decrypted: the website changed its key.',
    );
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

export default class DoujinDesu extends Connector {
    constructor() {
        super();
        super.id = 'doujindesu';
        super.label = 'DoujinDesu';
        this.tags = ['hentai', 'indonesian'];
        this.url = 'https://doujin.desu.xxx';
        // the image host answers 403 to a request without the website as referrer
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:[\w-]+\.)?(?:doujin\.desu\.xxx|doujindesu\.[a-z]+)$/.test(
            uri.origin,
        );
    }

    async _api(path, params = []) {
        const uri = new URL('/api' + path, this.url);
        params.forEach(([name, value]) => uri.searchParams.set(name, value));
        const request = new Request(uri, this.requestOptions);
        // only the API gets the secret, not the image hosts
        request.headers.set('x-app-secret', APP_SECRET);
        const response = await fetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const answer = await response.json();
        const data = answer && answer._enc_resp_ ? decryptAnswer(answer._enc_resp_) : answer;
        return { data, total: parseInt(response.headers.get('x-total-count'), 10) || 0 };
    }

    _slugOf(path) {
        const segments = path.split('/').filter(Boolean);
        return segments[segments.indexOf('manga') + 1] || segments.pop();
    }

    async _getMangaFromURI(uri) {
        const { data } = await this._api(
            '/manga/' + encodeURIComponent(this._slugOf(uri.pathname)),
        );
        return new Manga(this, `/manga/${data.slug}/`, data.title.trim());
    }

    async _getMangas() {
        const page = (number) =>
            this._api('/manga', [
                ['limit', LIMIT],
                ['offset', (number - 1) * LIMIT],
                ['sort', 'latest_chapter'],
            ]);
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, Math.ceil(first.total / LIMIT)), page, {
            concurrency: 3,
            perSecond: 3,
        });
        const seen = new Set();
        return [first, ...rest]
            .flatMap(({ data }) => data)
            .map((manga) => ({ id: `/manga/${manga.slug}/`, title: manga.title.trim() }))
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const { data } = await this._api('/manga/' + encodeURIComponent(this._slugOf(manga.id)));
        return data.chapters.map((chapter) => ({
            id: chapter.id,
            // as the extension of Keiyoushi names them
            title: `Chapter ${chapter.chapter_number}`,
        }));
    }

    async _getPages(chapter) {
        const { data } = await this._api('/chapters/' + encodeURIComponent(chapter.id));
        // the links of the pages are signed for a day, and HTML-escaped
        return data.content_urls.map((link) =>
            link.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, name) => ENTITIES[name]),
        );
    }
}

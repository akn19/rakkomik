import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';
import { aesCbcDecrypt, base64ToBytes, bytesToUtf8, utf8ToBytes } from '../engine/Crypto.mjs';

/*
 * KomikNesia (v2.komiknesiaku.com), as the KomikNesia extension of Keiyoushi reads it (src/id/komiknesia of
 * keiyoushi/extensions-source, 2026-12): everything comes from its API, whose answers may be encrypted (`encrypted:
 * true`: AES-CBC of `data`, the IV in its first 16 bytes, the key the text of `time / 32` with 8 decimals, padded to 32
 * characters). The mangas are /komik/<slug> of the website, the chapters /view/<slug>.
 */

const API = 'https://api-be.komiknesia.my.id/api';

/**
 * The text of an encrypted answer of the API (Keiyoushi: decrypt).
 */
export async function decryptAnswer(data, time) {
    const key = (time / 32).toFixed(8).padEnd(32, '0').slice(0, 32);
    const raw = base64ToBytes(data);
    if (raw.length < 16) {
        throw new Error('The encrypted answer is too short!');
    }
    return bytesToUtf8(await aesCbcDecrypt(raw.slice(16), utf8ToBytes(key), raw.slice(0, 16)));
}

export default class KomikNesia extends Connector {
    constructor() {
        super();
        super.id = 'komiknesia';
        super.label = 'KomikNesia';
        this.tags = ['manga', 'webtoon', 'indonesian'];
        this.url = 'https://v2.komiknesiaku.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:[\w-]+\.)?komiknesiaku\.com$/.test(uri.origin);
    }

    // nothing comes from the website itself (only from its API), and the website may be down while the API answers
    async _initializeConnector() {}

    // `/komik/<slug>` or `/view/<slug>`: the slug
    _slugOf(path) {
        return path.split('/').filter(Boolean).pop();
    }

    async _api(path, params = []) {
        const uri = new URL(API + path);
        params.forEach(([name, value]) => uri.searchParams.set(name, value));
        const response = await fetch(new Request(uri, this.requestOptions));
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const answer = await response.json();
        return answer && answer.encrypted
            ? JSON.parse(await decryptAnswer(answer.data, answer.time))
            : answer;
    }

    async _getMangaFromURI(uri) {
        const { data } = await this._api(
            '/comic/' + encodeURIComponent(this._slugOf(uri.pathname)),
        );
        return new Manga(this, '/komik/' + data.slug, data.title.trim());
    }

    async _getMangas() {
        const page = (number) =>
            this._api('/contents', [
                ['page', number],
                ['orderBy', 'Az'],
            ]);
        const first = await page(1);
        const rest = await inParallel(
            pagesFrom(2, (first.meta && first.meta.total_pages) || 1),
            page,
            {
                concurrency: 3,
                perSecond: 3,
            },
        );
        const seen = new Set();
        return [first, ...rest]
            .flatMap((answer) => answer.data || [])
            .map((manga) => ({ id: '/komik/' + manga.slug, title: manga.title.trim() }))
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const { data } = await this._api('/comic/' + encodeURIComponent(this._slugOf(manga.id)));
        return (data.chapters || []).map((chapter) => ({
            id: '/view/' + chapter.slug,
            title: chapter.title.trim(),
        }));
    }

    async _getPages(chapter) {
        const { data } = await this._api(
            '/chapters/slug/' + encodeURIComponent(this._slugOf(chapter.id)),
        );
        return data.images;
    }
}

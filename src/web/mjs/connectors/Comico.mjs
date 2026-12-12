import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import {
    sha256Hex,
    utf8ToBytes,
    bytesToUtf8,
    base64ToBytes,
    aesCbcDecrypt,
} from '../engine/Crypto.mjs';

/*
 * Comico (www.comico.jp), as HaruNeko reads it (Comico.ts; the Comico.moe extension of Keiyoushi is another website):
 * everything comes from api.comico.jp with the signed headers of the web client. The list is the pages of
 * /all_comic/new_release and /all_comic/read_for_free (counted from 0), the readable chapters are the free, rented,
 * unlocked and trial ones. Image addresses are AES encrypted; a chapter in EPUB format lists the images of its package.
 */

const WEB_KEY = '9241d2f090d01716feac20ae08ba791a';
const AES_KEY = 'a7fc9dc89f2c873d79397f8a0028a4cd';

export default class Comico extends Connector {
    constructor() {
        super();
        super.id = 'comico';
        super.label = 'Comico (コミコ)';
        this.tags = ['webtoon', 'japanese'];
        this.url = 'https://www.comico.jp';
        this.api = 'https://api.comico.jp';
        this.links = {
            login: 'https://www.comico.jp/login',
        };
    }

    async _fetchPOST(path) {
        const uid = '0.0.0.0';
        const time = Math.floor(Date.now() / 1000);
        const request = new Request(new URL(path, this.api), {
            method: 'GET',
            headers: {
                'x-referer': this.url,
                'x-origin': this.url,
                accept: 'application/json, text/plain, */*',
                'Accept-Language': 'ja-JP',
                'X-comico-client-os': 'other',
                'X-comico-client-store': 'other',
                'X-comico-request-time': time,
                'X-comico-check-sum': sha256Hex(WEB_KEY + uid + time),
                'X-comico-timezone-id': 'Europe/Paris',
                'X-comico-client-immutable-uid': uid,
                'X-comico-client-platform': 'web',
                'X-comico-client-accept-mature': 'Y',
            },
        });
        const { data } = await this.fetchJSON(request);
        return data;
    }

    // the chapters of a comic: its episodes, or its volumes
    _contentOf(data) {
        return (data.episode && data.episode.content) || (data.volume && data.volume.content);
    }

    async _getMangaFromURI(uri) {
        const data = await this._fetchPOST(uri.pathname);
        return new Manga(this, uri.pathname, this._contentOf(data).name.trim());
    }

    async _getMangas() {
        const mangas = new Map();
        for (const path of ['new_release', 'read_for_free']) {
            for (let page = 0, run = true; run; page++) {
                const data = await this._fetchPOST(`/all_comic/${path}?pageNo=${page}`);
                const contents = (data && data.contents) || [];
                contents
                    .map((manga) => ({
                        id: `/${manga.type}/${manga.id}`,
                        title: manga.name.trim(),
                    }))
                    .filter((manga) => !mangas.has(manga.id))
                    .forEach((manga) => mangas.set(manga.id, manga));
                run = contents.length > 0;
            }
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        const data = await this._fetchPOST(manga.id);
        return this._contentOf(data)
            .chapters.filter(
                (chapter) =>
                    chapter.activity.rented ||
                    chapter.activity.unlocked ||
                    chapter.salesConfig.free ||
                    chapter.hasTrial,
            )
            .map((chapter) => ({
                id: chapter.id,
                title: chapter.name.trim(),
            }))
            .reverse();
    }

    async _getPages(chapter) {
        const data = await this._fetchPOST(`${chapter.manga.id}/chapter/${chapter.id}/product`);
        const { images, epub } = data.chapter || {};
        if (data.content && data.content.chapterFileFormat == 'epub') {
            if (!epub) {
                throw new Error(`The chapter '${chapter.title}' is neither public, nor purchased!`);
            }
            return this._getEpubPages(epub);
        }
        if (!images || !images.length) {
            throw new Error(`The chapter '${chapter.title}' is neither public, nor purchased!`);
        }
        return Promise.all(images.map((image) => this.cookPictureUrl(image)));
    }

    // the images of the package of an EPUB chapter, in the order of its OPF manifest (HaruNeko: DecryptEpub)
    async _getEpubPages(epub) {
        const { rootPath, rootFileName, url, parameter, m2Parameter } =
            epub.chapterEpubIncludedFile;
        const root = (await this._decrypt(url)) + rootPath;
        const response = await fetch(
            new Request(`${root}${rootFileName}?${parameter}`, this.requestOptions),
        );
        const opf = new DOMParser().parseFromString(await response.text(), 'text/xml');
        return [...opf.querySelectorAll('item[media-type^="image/"]')].map(
            (item) => `${root}${item.getAttribute('href')}${m2Parameter.optimize}?${parameter}`,
        );
    }

    async _decrypt(encrypted) {
        // NOTE: the historic CryptoJS call passed an empty IV (Utf8 of empty Hex),
        // which decrypts identically to a zero IV (verified against fixtures).
        const decrypted = await aesCbcDecrypt(
            base64ToBytes(encrypted),
            utf8ToBytes(AES_KEY),
            new Uint8Array(16),
        );
        return bytesToUtf8(decrypted);
    }

    async cookPictureUrl(image) {
        return new URL(await this._decrypt(image.url)) + '?' + image.parameter;
    }
}

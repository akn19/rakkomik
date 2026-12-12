import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes } from '../engine/Crypto.mjs';

const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19];

/**
 * The reader of the website gets its pages encrypted (`initReader("<base64>", ...)`): the first bytes are masked with the
 * host name, the first 64 bytes then key a stream cipher (an RC4 variant) over the rest. This follows Utils.decryptData of
 * the HentaiNexus extension of Keiyoushi.
 */
export function decryptReaderData(encoded) {
    const data = base64ToBytes(encoded);
    const hostname = 'hentainexus.com';
    for (let i = 0; i < hostname.length; i++) {
        data[i] ^= hostname.charCodeAt(i);
    }
    const keyStream = data.subarray(0, 64);
    const ciphertext = data.subarray(64);
    const digest = Array.from({ length: 256 }, (_, index) => index);

    let primeIndex = 0;
    for (let i = 0; i < 64; i++) {
        primeIndex ^= keyStream[i];
        for (let j = 0; j < 8; j++) {
            primeIndex = primeIndex & 1 ? (primeIndex >>> 1) ^ 12 : primeIndex >>> 1;
        }
    }
    primeIndex &= 7;

    const swap = (one, other) => {
        const temp = digest[one];
        digest[one] = digest[other];
        digest[other] = temp;
    };
    let key = 0;
    for (let i = 0; i < 256; i++) {
        key = (key + digest[i] + keyStream[i % 64]) % 256;
        swap(i, key);
    }

    const q = PRIMES[primeIndex];
    let k = 0;
    let n = 0;
    let p = 0;
    let xorKey = 0;
    const plain = new Uint8Array(ciphertext.length);
    for (let i = 0; i < ciphertext.length; i++) {
        k = (k + q) % 256;
        n = (p + digest[(n + digest[k]) % 256]) % 256;
        p = (p + k + digest[k]) % 256;
        swap(k, n);
        xorKey = digest[(n + digest[(k + digest[(xorKey + p) % 256]) % 256]) % 256];
        plain[i] = ciphertext[i] ^ xorKey;
    }
    return new TextDecoder().decode(plain);
}

export default class HentaiNexus extends Connector {
    constructor() {
        super();
        super.id = 'hentainexus';
        super.label = 'HentaiNexus';
        this.tags = ['hentai', 'english'];
        this.url = 'https://hentainexus.com';
        // the earliest moment for the next request (see _fetchPaced)
        this.nextRequest = 0;
    }

    // the website allows one request a second (the images are on another host)
    async _fetchPaced(path, selector) {
        const now = Date.now();
        const start = Math.max(now, this.nextRequest);
        this.nextRequest = start + 1000;
        if (start > now) {
            await this.wait(start - now);
        }
        return this.fetchDOM(
            new Request(new URL(path, this.url), this.requestOptions),
            selector,
            3,
        );
    }

    async _getMangaFromURI(uri) {
        // a gallery (/view/<id>) or its reader (/read/<id>)
        const id = '/view/' + uri.pathname.split('/').filter(Boolean)[1];
        const data = await this._fetchPaced(id, 'h1.title');
        return new Manga(this, id, data[0].textContent.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const dom = await this._fetchPaced(page > 1 ? `/page/${page}` : '/');
            const mangas = [...dom.querySelectorAll('.container .column')]
                .map((element) => ({
                    link: element.querySelector('a[href]'),
                    title: element.querySelector('.card-header-title'),
                }))
                .filter(({ link, title }) => link && title)
                .map(({ link, title }) => ({
                    id: new URL(link.getAttribute('href'), this.url).pathname,
                    title: title.textContent.trim(),
                }));
            mangaList.push(...mangas);
            run = mangas.length > 0 && !!dom.querySelector('a.pagination-next[href]');
        }
        return mangaList;
    }

    async _getChapters(manga) {
        return [
            {
                id: manga.id.replace('view/', 'read/'),
                title: manga.title,
                language: '',
            },
        ];
    }

    async _getPages(chapter) {
        const scripts = await this._fetchPaced(chapter.id, 'script');
        const script = scripts.find((element) => element.text.includes('initReader('));
        if (!script) {
            throw new Error('The reader of the website holds no pages, its page may have changed!');
        }
        const encoded = script.text.split('initReader("')[1].split('",')[0];
        // the original image needs an account, the WebP image is there for everyone
        return JSON.parse(decryptReaderData(encoded))
            .filter((page) => page.type === 'image')
            .map(
                (page) => page.image_source || page.image || page.image_fallback || page.image_avif,
            );
    }
}

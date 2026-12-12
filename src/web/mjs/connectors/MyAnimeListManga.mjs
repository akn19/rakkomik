import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class MyAnimeListManga extends Connector {
    constructor() {
        super();
        super.id = 'myanimelistmanga';
        super.label = 'MyAnimeList (Manga)';
        this.tags = ['manga', 'high-quality', 'english'];
        this.url = 'https://myanimelist.net';
        this.links = {
            login: 'https://myanimelist.net/login.php',
        };
        this.config = {
            throttle: {
                label: 'Throttle Requests [ms]',
                description:
                    'Enter the timespan in [ms] to delay consecuitive HTTP requests.\nThe website may reject to many consecuitive requests',
                input: 'numeric',
                min: 0,
                max: 5000,
                value: 500,
            },
        };
    }

    async _getMangaFromURI(uri) {
        // the manga is addressed by its path (/store/manga/<id>/<name>), as in the list of the store
        const request = new Request(uri, this.requestOptions);
        const [body] = await this.fetchDOM(request, 'body');
        const heading = body.querySelector('h1.comic-detail-title');
        const meta = body.querySelector('meta[property="og:title"]');
        return new Manga(this, uri.pathname, (heading ? heading.textContent : meta.content).trim());
    }

    async _getMangas() {
        const mangaList = [];
        const seen = new Set();
        for (let page = 1; ; page++) {
            const mangas = await this._getMangasFromPage(page);
            // a page past the end may repeat the last one
            const fresh = mangas.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
            if (!fresh.length) {
                return mangaList;
            }
            mangaList.push(...fresh);
        }
    }

    async _getMangasFromPage(page) {
        const uri = new URL('/store/search?p=' + page, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.items a.item');
        return data
            .filter((element) => element.querySelector('span.title'))
            .map((element) => {
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: element.querySelector('span.title').textContent.trim(),
                };
            });
    }

    async _getChapters(manga) {
        let request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div.v-manga-store-purchase-bulk-button');
        const jObject = JSON.parse(data[0].dataset['items']);
        return jObject
            .filter((element) => element.is_previewable || element.is_free || element.is_possessed)
            .filter((element) => !element.viewer_url.includes('novel_viewer'))
            .map((element) => {
                const isPossessed = !element.is_possessed ? false : element.is_possessed; //value can be null instead of false
                const isFull = element.is_free || isPossessed;
                let title = element.numbering_text.trim();
                title += isFull ? '' : ' [Preview]';
                return {
                    id: this.getRootRelativeOrAbsoluteLink(
                        isFull ? element.viewer_url : element.preview_url,
                        this.url,
                    ),
                    title: title,
                    language: '',
                };
            });
    }

    async _getPages(chapter) {
        // novels open in a modified Publus reader, which is not supported
        if (/novel_viewer/.test(chapter.id)) {
            throw new Error('Novels are not supported!');
        }
        const url = new URL(chapter.id, this.url);
        const request = new Request(url, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.v-manga-store-viewer');
        if (data.length === 0) {
            throw new Error(
                'This chapter is not available, you must first login (and own it) to see it!',
            );
        }
        const { manuscript } = JSON.parse(data[0].dataset.state);
        return manuscript.filenames.map((file) =>
            this.createConnectorURI({
                imageUrl: `${manuscript.image_base_url}/${file}?${manuscript.query_params_part}`,
                mode: 'xor',
            }),
        );
    }

    async _handleConnectorURI(payload) {
        await this.wait(this.config.throttle.value);
        // the images are encrypted: [flag, key size, key..., data XOR key...]
        const request = new Request(payload.imageUrl, this.requestOptions);
        request.headers.set('x-referer', new URL(payload.imageUrl).origin);
        const response = await fetch(request);
        if (!response.ok) {
            throw new Error(`Failed to receive the image (status: ${response.status})`);
        }
        const data = {
            mimeType: response.headers.get('content-type'),
            data: this._decryptImage(await response.arrayBuffer()),
        };
        this._applyRealMime(data);
        return data;
    }

    _decryptImage(encrypted) {
        // create a view for the buffer
        let data = new Uint8Array(encrypted);
        //let flag = data[0];
        let keySize = data[1];
        let key = data.slice(2, 2 + keySize);
        let decrypted = data.slice(2 + keySize);
        for (let index in decrypted) {
            decrypted[index] ^= key[index % key.length];
        }
        return decrypted;
    }
}

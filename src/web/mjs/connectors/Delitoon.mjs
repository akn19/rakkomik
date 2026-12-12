import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel } from '../engine/Parallel.mjs';
import { aesCbcDecrypt, base64ToBytes, bytesToUtf8, utf8ToBytes } from '../engine/Crypto.mjs';

/*
 * Delitoon became Lezhin (French) on the Balcony platform of Lezhin: the same API, the same aliases of series and
 * episodes, on www.lezhinfr.com. Some episodes are scrambled: each image is cut into 4x4 tiles whose order is encrypted
 * with a key that the API gives for the episode.
 */
export default class Delitoon extends Connector {
    constructor() {
        super();
        super.id = 'delitoon';
        super.label = 'Delitoon';
        this.tags = ['webtoon', 'french'];
        this.url = 'https://www.lezhinfr.com';
        this.api = this.url + '/api/balcony-api-v2/';
        this.links = {
            login: 'https://www.lezhinfr.com/user/login',
        };
        this.requestOptions.headers.set('x-balcony-id', 'LEZHINFR_COM');
        this.requestOptions.headers.set('x-balcony-timeZone', 'Europe/Paris');
        this.requestOptions.headers.set('x-platform', 'WEB');
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    // links of the old domain still name the same series
    canHandleURI(uri) {
        return /^(www\.)?(lezhinfr|delitoon)\.com$/.test(uri.hostname);
    }

    async _getMangaFromURI(uri) {
        await this.getToken();
        const mangaid = uri.pathname.match(/\/detail\/([^/]+)/)[1];
        const { data } = await this.fetchBalcony(`contents/${mangaid}?isNotLoginAdult=true`);
        return new Manga(this, mangaid, data.title.trim());
    }

    // the search answers only for a text: the series are collected over every letter and digit
    async _getMangas() {
        const characters = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
        const results = await inParallel(
            characters,
            (character) =>
                this.fetchBalcony(
                    `search/all?searchText=${character}&isCheckDevice=true&isIncludeAdult=true&contentsThumbnailType=MAIN`,
                ),
            { wait: (ms) => this.wait(ms) },
        );
        const mangas = new Map();
        for (const { data } of results) {
            const entries = Array.isArray(data) ? data : data.contents || data.content || [];
            for (const entry of entries) {
                mangas.set(entry.alias, { id: entry.alias, title: entry.title.trim() });
            }
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        await this.getToken();
        const { data } = await this.fetchBalcony(`contents/${manga.id}?isNotLoginAdult=true`);
        return data.episodes
            .map((episode) => ({
                id: episode.alias,
                title: episode.subTitle
                    ? `${episode.title.trim()} : ${episode.subTitle.trim()}`
                    : episode.title.trim(),
            }))
            .reverse();
    }

    async _getPages(chapter) {
        await this.getToken();
        const { data, error } = await this.fetchBalcony(
            `contents/viewer/${chapter.manga.id}/${chapter.id}?isNotLoginAdult=true`,
        );
        if (error) {
            switch (error.code) {
                case 'NOT_LOGIN_USER':
                    throw new Error('You must be logged to view this chapter !');
                case 'UNAUTHORIZED_CONTENTS':
                    throw new Error('You must unlock this chapter first !');
                case 'ADULT_ONLY_CONTENTS':
                    throw new Error('This chapter is for adults only, log in to view it !');
                default:
                    throw new Error('Unknown error : ' + error.code);
            }
        }
        if (!data.isScramble) {
            return data.images.map((image) => this.createConnectorURI({ url: image.imagePath }));
        }
        // the key that decrypts the order of the tiles of every image of the episode
        const { data: key } = await this.fetchBalcony(
            `contents/images/${chapter.manga.id}/${chapter.id}`,
            { line: data.images[0].line },
        );
        const keyBytes = utf8ToBytes(key);
        return Promise.all(
            data.images.map(async (image) => {
                const order = await aesCbcDecrypt(
                    base64ToBytes(image.point),
                    keyBytes,
                    keyBytes.slice(0, 16),
                );
                return this.createConnectorURI({
                    url: image.imagePath,
                    order: JSON.parse(bytesToUtf8(order)),
                    height: image.defaultHeight,
                });
            }),
        );
    }

    async _handleConnectorURI(payload) {
        const response = await fetch(new Request(payload.url, this.requestOptions));
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${payload.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const image = await response.blob();
        if (!payload.order) {
            const data = await this._blobToBuffer(image);
            this._applyRealMime(data);
            return data;
        }
        return this._blobToBuffer(await this.unscramble(image, payload.order, payload.height));
    }

    // the tile at place `index` goes to place `order[index]`, the height of a tile comes from the height of the episode
    async unscramble(image, order, height) {
        const bitmap = await createImageBitmap(image);
        try {
            const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
            const context = canvas.getContext('2d');
            const pieceWidth = bitmap.width / 4;
            const pieceHeight = height / 4;
            order.forEach((to, from) => {
                context.drawImage(
                    bitmap,
                    (from % 4) * pieceWidth,
                    Math.floor(from / 4) * pieceHeight,
                    pieceWidth,
                    pieceHeight,
                    (to % 4) * pieceWidth,
                    Math.floor(to / 4) * pieceHeight,
                    pieceWidth,
                    pieceHeight,
                );
            });
            return canvas.convertToBlob({ type: 'image/webp', quality: 1 });
        } finally {
            bitmap.close();
        }
    }

    async fetchBalcony(endpoint, body) {
        const request = new Request(new URL(endpoint, this.api), {
            ...this.requestOptions,
            method: body ? 'POST' : 'GET',
            body: body ? JSON.stringify(body) : undefined,
        });
        request.headers.set('content-type', 'application/json');
        const response = await fetch(request);
        // a refused episode comes with its reason (`error.code`), also when the status is not 200
        const data = await response.json().catch(() => undefined);
        if (data && (response.ok || data.error)) {
            return data;
        }
        throw new Error(
            `Failed to receive content from "${request.url}" (status: ${response.status}) - ${response.statusText}`,
        );
    }

    // the session of the website (after a login in its window) carries the token of the API
    async getToken() {
        const uri = new URL('/api/auth/session', this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchJSON(request);
        if (data.user) {
            this.requestOptions.headers.set(
                'authorization',
                'Bearer ' + data.user.accessToken.token,
            );
        } else {
            this.requestOptions.headers.delete('authorization');
        }
    }
}

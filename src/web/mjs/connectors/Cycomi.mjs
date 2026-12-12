import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class CyComi extends Connector {
    constructor() {
        super();
        super.id = 'cycomi';
        super.label = 'CyComi';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://cycomi.com';
        this.apiUrl = 'https://web.cycomi.com/api';
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:www\.)?cycomi\.com$/.test(uri.origin);
    }

    async _getMangaFromURI(uri) {
        const id = new URL(uri).pathname.split('/').pop();
        const request = new Request(`${this.apiUrl}/title/detail?titleId=${id}`);
        const { data } = await this.fetchJSON(request);
        return new Manga(this, data.titleId.toString(), data.titleName.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 0, run = true; run; page++) {
            const request = new Request(
                `${this.apiUrl}/home/paginatedList?limit=${50}&page=${page}`,
            );
            const { data } = await this.fetchJSON(request, this.requestOptions);
            const mangas = data.reduce((accumulator, entry) => {
                if (entry) {
                    const titles = entry.titles.map((manga) => {
                        return { id: manga.titleId.toString(), title: manga.titleName };
                    });
                    accumulator.push(...titles);
                }
                return accumulator;
            }, []);
            mangaList.push(...mangas);
            run = mangas.length > 0;
        }
        return mangaList;
    }

    async _getChapters(manga) {
        return [
            ...(await this._fetchMangaChapters(manga)),
            ...(await this._fetchMangaVolumes(manga)),
        ];
    }

    // the pages of a list of the API, which point to the next one with `nextCursor`
    async _fetchPaginatedList(path) {
        const items = [];
        for (let cursor = undefined, run = true; run;) {
            const uri = new URL(this.apiUrl + path);
            if (cursor) {
                uri.searchParams.set('cursor', cursor);
            }
            const { data, resultCode, nextCursor } = await this.fetchJSON(
                new Request(uri, this.requestOptions),
            );
            if (resultCode !== 1 || !Array.isArray(data)) {
                break;
            }
            items.push(...data);
            run = !!nextCursor && nextCursor !== cursor && data.length > 0;
            cursor = nextCursor;
        }
        return items;
    }

    // the volumes (HaruNeko: singleBook/paginatedList, singleBook/list is gone)
    async _fetchMangaVolumes(manga) {
        const volumes = await this._fetchPaginatedList(
            `/singleBook/paginatedList?sort=1&limit=100&titleId=${manga.id}&isWebOnly=0`,
        );
        return volumes.map((volume) => {
            const title = [volume.name, volume.subName || volume.stories]
                .filter((item) => item)
                .join(' - ');
            return { id: '/singleBook/detail?singleBookId=' + volume.id, title };
        });
    }

    // the chapters, the newest first (Keiyoushi: sort=2)
    async _fetchMangaChapters(manga) {
        const chapters = await this._fetchPaginatedList(
            `/chapter/paginatedList?titleId=${manga.id}&sort=2`,
        );
        return chapters.map((chapter) => {
            const title = [chapter.name, chapter.subName].filter((item) => item).join(' - ');
            return {
                id: `/chapter/page/list?titleId=${manga.id}&chapterId=${chapter.id}`,
                title,
            };
        });
    }

    async _getPages(chapter) {
        const pages = chapter.id.startsWith('/singleBook/')
            ? await this._fetchVolumePages(chapter)
            : await this._fetchChapterPages(chapter);
        if (!pages.length) {
            throw new Error(`The chapter '${chapter.title}' is neither public, nor purchased!`);
        }
        return pages;
    }

    async _fetchVolumePages(volume) {
        const id = new URL(this.apiUrl + volume.id).searchParams.get('singleBookId');
        const request = new Request(
            `${this.apiUrl}/singleBook/page/list?singleBookId=${id}`,
            this.requestOptions,
        );
        const { data, resultCode } = await this.fetchJSON(request);
        return resultCode !== 1 || !data ? [] : this._mapPages(volume, data.pages || []);
    }

    async _fetchChapterPages(chapter) {
        const uri = new URL(this.apiUrl + chapter.id);
        const request = new Request(uri.origin + uri.pathname, {
            ...this.requestOptions,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                titleId: parseInt(uri.searchParams.get('titleId')),
                chapterId: parseInt(uri.searchParams.get('chapterId')),
            }),
        });
        const { data, resultCode } = await this.fetchJSON(request);
        return resultCode !== 1 || !data ? [] : this._mapPages(chapter, data.pages || []);
    }

    _mapPages(container, pages) {
        // pages without a type are images too (Keiyoushi takes every page)
        return pages
            .filter((page) => page.image && (!page.type || page.type === 'image'))
            .sort((self, other) => self.pageNumber - other.pageNumber)
            .map((page) =>
                page.image.includes('/end_page/')
                    ? page.image
                    : this.createConnectorURI(page.image),
            );
    }

    async _handleConnectorURI(payload) {
        const uri = new URL(payload);
        const request = new Request(uri, this.requestOptions);
        const response = await fetch(request);
        const buffer = await response.arrayBuffer();
        const parts = new URL(payload).pathname.split('/');
        // the key is a part of the path (Keiyoushi: the fourth one)
        const passphrase =
            parts.filter((part) => /^[0-9a-zA-Z]{32}$/.test(part)).shift() || parts[4];
        const data = {
            mimeType: response.headers.get('content-type'),
            data: this.decrypt(new Uint8Array(buffer), passphrase),
        };
        this._applyRealMime(data);
        return data;
    }

    _makeKey(passphrase) {
        const key = new Uint8Array(Array(256).keys());
        for (let index = 0, indexSwap = 0; index < key.length; index++) {
            indexSwap =
                (indexSwap + key[index] + passphrase.charCodeAt(index % passphrase.length)) % 256;
            const temp = key[index];
            key[index] = key[indexSwap];
            key[indexSwap] = temp;
        }
        return key;
    }

    decrypt(encrypted, passphrase) {
        const key = this._makeKey(passphrase);
        const decrypted = new Uint8Array(encrypted.length);
        for (
            let index = 0, indexKeySwapSource = 0, indexKeySwapTarget = 0;
            index < encrypted.length;
            index++
        ) {
            indexKeySwapSource = (indexKeySwapSource + 1) % 256;
            indexKeySwapTarget = (indexKeySwapTarget + key[indexKeySwapSource]) % 256;
            const temp = key[indexKeySwapSource % 256];
            key[indexKeySwapSource % 256] = key[indexKeySwapTarget];
            key[indexKeySwapTarget] = temp;
            const xor = key[(key[indexKeySwapSource] + key[indexKeySwapTarget]) % 256];
            decrypted[index] = encrypted[index] ^ xor;
        }
        return decrypted;
    }
}

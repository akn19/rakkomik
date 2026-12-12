import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * A website of the ComiciViewer, as the comiciviewer theme of Keiyoushi reads it (lib-multisrc/comiciviewer of
 * keiyoushi/extensions-source, 2026-12): the list pages of /series/list/up/<page>, everything else from the API of the
 * website (/api/episodes, /api/episodes/<id>, /api/book/contentsInfo). The images are cut into 4x4 tiles that the
 * `scramble` of each page puts back in place. Other ComiciViewer websites extend this class.
 */
export default class YoungChampion extends Connector {
    constructor() {
        super();
        super.id = 'youngchampion';
        super.label = 'YoungChampion';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://youngchampion.jp';
        // not used any more (the API is /api of this.url), kept for the websites that extend this class
        this.apiUrl = this.url;
        this.defaultOrder = [];
        this.links = {
            login: 'https://youngchampion.jp/signin',
        };
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                this.defaultOrder.push([i, j]);
            }
        }

        this.mangaListPath = '/series/list/up/{page}';
        this.queryManga = 'div.series-list-item';
        this.queryMangaLink = 'a.series-list-item-link';
        this.queryMangaTitle =
            'div.series-list-item-h span[data-e2e="sliTitle"], div.series-list-item-h span';
        this.queryMangaNextPage = 'a.g-pager-link.mode-active + a.g-pager-link';
    }

    // `/series/<hash>`, `/series/<hash>/new` or `/<magazine>/series/<hash>`: the path without the `/new`, and the hash
    _seriesOf(path) {
        const match = path.match(/^((?:\/[^/]+)?\/series\/([^/]+))/);
        if (!match) {
            throw new Error(`The address "${path}" is no series of ${this.label}!`);
        }
        return { id: match[1], prefix: match[1].replace(/\/series\/[^/]+$/, ''), hash: match[2] };
    }

    _apiRequest(path, params, referer) {
        const uri = new URL('/api' + path, this.url);
        Object.entries(params || {}).forEach(([name, value]) => uri.searchParams.set(name, value));
        const request = new Request(uri, this.requestOptions);
        request.headers.set('accept', 'application/json');
        request.headers.set('x-origin', this.url);
        request.headers.set('x-referer', referer || this.url + '/');
        return request;
    }

    _fetchSeries(hash) {
        return this.fetchJSON(
            this._apiRequest('/episodes', {
                seriesHash: hash,
                episodeFrom: 1,
                episodeTo: 9999,
            }),
        );
    }

    async _getMangaFromURI(uri) {
        const { id, hash } = this._seriesOf(uri.pathname);
        const { series } = await this._fetchSeries(hash);
        return new Manga(this, id, series.summary.name.trim());
    }

    async _getMangas() {
        const mangas = [];
        const seen = new Set();
        for (let page = 1, next = true; next; page++) {
            const { mangas: found, hasNext } = await this._fetchMangasPage(page);
            const fresh = found.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
            mangas.push(...fresh);
            next = hasNext && fresh.length > 0;
        }
        return mangas;
    }

    // the mangas of a list page (none after the last one)
    async _getMangasFromPage(page) {
        const { mangas, active } = await this._fetchMangasPage(page);
        // a page after the last one may show the last one again
        return active !== undefined && page >= 1 && active !== page ? [] : mangas;
    }

    async _fetchMangasPage(page) {
        const uri = new URL(this.mangaListPath.replace('{page}', page), this.url);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        const mangas = [...dom.querySelectorAll(this.queryManga)]
            .map((element) => {
                const link =
                    element.tagName === 'A' ? element : element.querySelector(this.queryMangaLink);
                const title = element.querySelector(this.queryMangaTitle) || link;
                if (!link || !title) {
                    return undefined;
                }
                const path = new URL(link.getAttribute('href'), uri).pathname;
                return {
                    id: /\/series\//.test(path) ? this._seriesOf(path).id : path,
                    title: title.textContent.trim(),
                };
            })
            .filter(Boolean);
        const active = dom.querySelector('a.g-pager-link.mode-active');
        return {
            mangas,
            hasNext: !!dom.querySelector(this.queryMangaNextPage),
            active: active ? parseInt(active.textContent.trim()) || undefined : undefined,
        };
    }

    async _getChapters(manga) {
        const { prefix, hash } = this._seriesOf(manga.id);
        const { series } = await this._fetchSeries(hash);
        // the oldest comes first
        return (series.episodes || [])
            .map((episode) => ({
                id: `${prefix}/episodes/${episode.id}`,
                title: episode.title.trim(),
            }))
            .reverse();
    }

    async _getPages(chapter) {
        const referer = new URL(chapter.id, this.url).href;
        const episodeId = chapter.id.split('/').filter(Boolean).pop();
        const { episode } = await this.fetchJSON(
            this._apiRequest('/episodes/' + episodeId, {}, referer),
        );
        const viewer = (episode.content || []).find((content) => content.type === 'viewer');
        if (!viewer || !viewer.viewerId) {
            // a chapter without the viewer has plain images
            const images = (episode.content || [])
                .filter((content) => content.type === 'image' && content.url)
                .map((content) => content.url);
            if (!images.length) {
                throw new Error(`The chapter '${chapter.title}' is neither public, nor purchased!`);
            }
            return images;
        }
        const coord = await this._fetchCoordInfo(viewer.viewerId, episode.contentId, referer);
        if (!coord.result || !coord.result.length) {
            throw new Error(`The chapter '${chapter.title}' is neither public, nor purchased!`);
        }
        return coord.result
            .sort((a, b) => a.sort - b.sort)
            .map((image) =>
                this.createConnectorURI({
                    url: image.imageUrl,
                    scramble: image.scramble,
                }),
            );
    }

    async _handleConnectorURI(payload) {
        const request = new Request(new URL(payload.url), this.requestOptions);
        request.headers.set('x-origin', this.url);
        request.headers.set('x-referer', this.url + '/');
        const res = await fetch(request);
        const blob = await res.blob();
        if (!payload.scramble) {
            const data = await this._blobToBuffer(blob);
            this._applyRealMime(data);
            return data;
        }
        const image = await createImageBitmap(blob);
        const canvas = this._descramble(image, payload.scramble);
        const blobFinally = await this._canvasToBlob(canvas);
        return this._blobToBuffer(blobFinally);
    }

    async _fetchCoordInfo(viewerId, contentId, referer) {
        // the id of the account when logged in (purchased chapters), nothing otherwise
        let userId = '';
        try {
            const { user } = await this.fetchJSON(this._apiRequest('/user/info', {}, referer));
            userId = (user && user.id) || '';
        } catch {
            userId = '';
        }
        const params = {
            'comici-viewer-id': viewerId,
            contentId: contentId !== undefined && contentId !== null ? contentId : '',
            'user-id': userId,
            'page-from': 0,
        };
        // the first request gives the number of pages, the second one the pages
        const { totalPages } = await this.fetchJSON(
            this._apiRequest('/book/contentsInfo', { ...params, 'page-to': 0 }, referer),
        );
        return this.fetchJSON(
            this._apiRequest('/book/contentsInfo', { ...params, 'page-to': totalPages }, referer),
        );
    }

    _decodeScrambleArray(scramble) {
        const decoded = [];
        const encoded = scramble.replace(/\s+/g, '').slice(1).slice(0, -1).split(',');
        for (let i = 0; i < this.defaultOrder.length; i++) {
            decoded.push(this.defaultOrder[encoded[i]]);
        }
        return decoded;
    }

    _descramble(imageDom, scrambleString) {
        const width = imageDom.width;
        const height = imageDom.height;

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        const context = canvas.getContext('2d');
        const decodedArray = this._decodeScrambleArray(scrambleString);
        const tileWidth = Math.floor(width / 4);
        const tileHeight = Math.floor(height / 4);
        for (let k = 0, i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                const x = decodedArray[k][0],
                    y = decodedArray[k][1];
                context.drawImage(
                    imageDom,
                    tileWidth * x,
                    tileHeight * y,
                    tileWidth,
                    tileHeight,
                    tileWidth * i,
                    tileHeight * j,
                    tileWidth,
                    tileHeight,
                );
                k++;
            }
        }
        // the strips right of and below the tiles are not scrambled
        const tilesWidth = tileWidth * 4;
        const tilesHeight = tileHeight * 4;
        if (tilesWidth < width) {
            context.drawImage(
                imageDom,
                tilesWidth,
                0,
                width - tilesWidth,
                height,
                tilesWidth,
                0,
                width - tilesWidth,
                height,
            );
        }
        if (tilesHeight < height) {
            context.drawImage(
                imageDom,
                0,
                tilesHeight,
                tilesWidth,
                height - tilesHeight,
                0,
                tilesHeight,
                tilesWidth,
                height - tilesHeight,
            );
        }
        return canvas;
    }

    _canvasToBlob(canvas) {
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
}

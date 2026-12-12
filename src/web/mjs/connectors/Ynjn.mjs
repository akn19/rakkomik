import Manga from '../engine/Manga.mjs';
import Connector from '../engine/Connector.mjs';

/*
 * ヤンジャン！ (ynjn.jp), as the YnJn extension of Keiyoushi reads it (src/ja/ynjn of keiyoushi/extensions-source,
 * 2026-12): everything comes from webapi.ynjn.jp. The list is read from the labels of the website
 * (/title/category/LABEL, 12 titles a page), the episodes from /title/<id>/episode?isGetAll=true and the pages from
 * /viewer; every image is cut into 4 x 4 blocks that are mirrored on the diagonal.
 */
export default class YnJn extends Connector {
    constructor() {
        super();
        super.id = 'ynjn';
        super.label = 'ヤンジャン！(ynjn)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://ynjn.jp';
        this.apiUrl = 'https://webapi.ynjn.jp';
    }

    async _fetchAPI(path, params = {}) {
        const uri = new URL(path, this.apiUrl);
        Object.entries(params).forEach(([name, value]) => uri.searchParams.set(name, value));
        const { data } = await this.fetchJSON(new Request(uri, this.requestOptions));
        return data;
    }

    async _getMangaFromURI(uri) {
        // /title/<id> or /viewer/<id>/<episode>
        const id = uri.pathname.split('/')[2];
        const { book } = await this._fetchAPI(`/book/${id}`);
        return new Manga(this, id, book.name.trim());
    }

    async _getMangas() {
        const { labels } = await this._fetchAPI('/labels');
        const mangas = new Map();
        for (const label of labels) {
            for (let page = 1, run = true; run; page++) {
                const data = await this._fetchAPI('/title/category/LABEL', {
                    id: label.id,
                    page,
                    sort: 'TITLE_SORT_POPULARITY',
                });
                const titles = data.titles || [];
                titles
                    .filter((title) => !mangas.has(`${title.id}`))
                    .forEach((title) =>
                        mangas.set(`${title.id}`, { id: `${title.id}`, title: title.name.trim() }),
                    );
                run = titles.length > 0 && (page - 1) * 12 + titles.length < data.total_count;
            }
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        const { episodes } = await this._fetchAPI(`/title/${manga.id}/episode`, {
            isGetAll: 'true',
        });
        // the episodes come oldest first
        return episodes
            .map((episode) => ({
                id: `${episode.id}`,
                title: episode.name.trim(),
            }))
            .reverse();
    }

    async _getPages(chapter) {
        const { pages } = await this._fetchAPI('/viewer', {
            titleId: chapter.manga.id,
            episodeId: chapter.id,
        });
        return pages
            .filter((page) => page.manga_page)
            .map((page) => this.createConnectorURI(page.manga_page.page_image_url));
    }

    async _handleConnectorURI(payload) {
        const uri = new URL(payload, this.url);
        const request = new Request(uri, this.requestOptions);
        const response = await fetch(request);

        let data = await response.blob();
        data = await this._descrambleImage(data);
        return this._blobToBuffer(data);
    }

    async _descrambleImage(data) {
        let bitmap = await createImageBitmap(data);
        return new Promise((resolve) => {
            let canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const ctx = canvas.getContext('2d');
            const imageWidth = bitmap.width;
            const imageHeight = bitmap.height;
            const blockWidth = Math.floor(imageWidth / 4);
            const blockHeight = Math.floor(imageHeight / 4);
            ctx.clearRect(0, 0, imageWidth, imageHeight);
            ctx.drawImage(bitmap, 0, 0, imageWidth, imageHeight);
            let y = undefined;

            for (let blockIndex = 0; blockIndex < 16; blockIndex++) {
                const A = Math.floor(blockIndex / 4) * blockHeight;
                const P = (blockIndex % 4) * blockWidth;
                const s = Math.floor(blockIndex / 4);
                const C = ((y = (blockIndex % 4) * 4 + s) % 4) * blockWidth;
                const k = Math.floor(y / 4) * blockHeight;
                ctx.drawImage(bitmap, P, A, blockWidth, blockHeight, C, k, blockWidth, blockHeight);
            }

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

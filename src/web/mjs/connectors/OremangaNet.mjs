import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Oremanga left WordPress for an application with a JSON API under /api/v1 (as the OreManga extension of Keiyoushi
 * reads it, src/th/oremanga of keiyoushi/extensions-source, 2026-12). The mangas are /manga/<slug> (the old
 * /series/<slug>/ of stored lists still names the same slug), the chapters /manga/<slug>/chapter-<number>. Some
 * images come cut into tiles that the reader puts back in place (`puzzle`).
 */
export default class OremangaNet extends Connector {
    constructor() {
        super();
        super.id = 'oremanga';
        super.label = 'Oremanga';
        this.tags = ['manga', 'webtoon', 'thai'];
        this.url = 'https://www.oremanga.net';
    }

    // `/manga/<slug>`, `/series/<slug>/` or `/manga/<slug>/chapter-<number>`: the slug
    _slugOf(path) {
        const parts = path.split('/').filter(Boolean);
        return parts[0] === 'manga' || parts[0] === 'series' ? parts[1] : parts.pop();
    }

    async _api(path, referer) {
        const request = new Request(new URL('/api/v1' + path, this.url), this.requestOptions);
        request.headers.set('accept', 'application/json');
        request.headers.set('x-referer', referer || this.url + '/');
        return this.fetchJSON(request);
    }

    async _getMangaFromURI(uri) {
        const slug = this._slugOf(uri.pathname);
        const series = await this._api('/series/' + encodeURIComponent(slug));
        return new Manga(this, '/manga/' + series.slug, series.titleTh.trim());
    }

    async _getMangas() {
        const mangas = [];
        const seen = new Set();
        for (let page = 1, more = true; more; page++) {
            const data = await this._api('/series?sort=popular&page=' + page);
            const items = data.items || [];
            items.forEach((item) => {
                const id = '/manga/' + item.slug;
                if (!seen.has(id)) {
                    seen.add(id);
                    mangas.push({ id, title: item.titleTh.trim() });
                }
            });
            more = data.hasMore === true && items.length > 0;
        }
        return mangas;
    }

    async _getChapters(manga) {
        const series = await this._api('/series/' + encodeURIComponent(this._slugOf(manga.id)));
        return (series.chapters || []).map((chapter) => {
            const number = String(Number(chapter.number));
            return {
                id: `/manga/${series.slug}/chapter-${number}`,
                title: 'ตอนที่ ' + number + (chapter.title ? ' - ' + chapter.title.trim() : ''),
            };
        });
    }

    async _getPages(chapter) {
        const slug = this._slugOf(chapter.id);
        const number = chapter.id.split('/chapter-').pop();
        const data = await this._api(
            `/series/${encodeURIComponent(slug)}/chapters/${encodeURIComponent(number)}`,
            new URL(chapter.id, this.url).href,
        );
        return data.pages.map((page) =>
            page.puzzle
                ? this.createConnectorURI({ url: page.src, puzzle: page.puzzle })
                : page.src,
        );
    }

    // the tiles of an image put back in place: each tile is [srcX, srcY, destX, destY] of tw x th
    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        const response = await fetch(request);
        const image = await createImageBitmap(await response.blob());
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        // the tiles need not cover the whole image: the reader draws it whole underneath
        context.drawImage(image, 0, 0);
        const { tw, th, tiles } = payload.puzzle;
        tiles.forEach(([srcX, srcY, destX, destY]) => {
            context.drawImage(image, srcX, srcY, tw, th, destX, destY, tw, th);
        });
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
        return this._blobToBuffer(blob);
    }
}

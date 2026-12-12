import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * VNSharing, as HaruNeko reads it (VNSharing.ts): the mangas are /index/read/<id>/0/<name>, listed by
 * /index/KhamPha/newest/<page>, the chapters /index/read/<id>/<chapter id>/<name>.
 */
export default class VNSharing extends Connector {
    constructor() {
        super();
        super.id = 'vnsharing';
        super.label = 'VNSharing';
        this.tags = ['manga', 'vietnamese'];
        this.url = 'https://truyen.vnsharing.site';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        return /^https?:\/\/truyen\.vnsharing\.site$/.test(uri.origin);
    }

    async _getMangaFromURI(uri) {
        const request = new Request(new URL(uri.pathname, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div.banner_info_read p.title');
        return new Manga(this, uri.pathname, data[0].textContent.trim());
    }

    async _getMangas() {
        const mangas = [];
        const seen = new Set();
        for (let page = 1; ; page++) {
            const request = new Request(
                new URL('/index/KhamPha/newest/' + page, this.url),
                this.requestOptions,
            );
            const data = await this.fetchDOM(request, 'li.browse_result_item a.title');
            // past the last page the website answers no mangas, or the same ones again
            const fresh = data
                .map((element) => ({
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: element.textContent.trim(),
                }))
                .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
            if (fresh.length === 0) {
                return mangas;
            }
            mangas.push(...fresh);
        }
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(
            request,
            'ul#manga-info-list li.browse_result_item a.title',
        );
        return data.map((element) => ({
            id: this.getRootRelativeOrAbsoluteLink(element, this.url),
            title: element.textContent.trim(),
        }));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div.read_content source#manga_page');
        return data.map((element) =>
            this.getAbsolutePath(element.dataset.src || element.getAttribute('src'), request.url),
        );
    }
}

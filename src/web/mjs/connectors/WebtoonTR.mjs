import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * WebtoonTR, as HaruNeko reads it (WebtoonTR.ts): the webtoons are /_/<slug>, all of them listed on /webtoon-listesi,
 * the chapters /_/<slug>/<number>.
 */
export default class WebtoonTR extends Connector {
    constructor() {
        super();
        super.id = 'webtoontr';
        super.label = 'WebtoonTR';
        this.tags = ['webtoon', 'turkish'];
        this.url = 'https://webtoontr.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:www\.)?webtoontr\.com$/.test(uri.origin);
    }

    async _getMangaFromURI(uri) {
        const request = new Request(new URL(uri.pathname, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div.tanitim li.list-group-item blockquote.h3');
        return new Manga(this, uri.pathname, data[0].textContent.trim());
    }

    async _getMangas() {
        const request = new Request(new URL('/webtoon-listesi', this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'ul.list-inline li a');
        return data.map((element) => ({
            id: this.getRootRelativeOrAbsoluteLink(element, this.url),
            title: element.textContent.trim(),
        }));
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'table.table tbody tr td a');
        return data.map((element) => {
            // "<webtoon> - <chapter>"
            const label = (element.querySelector('b') || element).textContent;
            const parts = label.split(' - ');
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: (parts.length > 1 ? parts[1] : label).trim(),
            };
        });
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'source.cImg');
        return data.map((element) =>
            this.getAbsolutePath(element.dataset.src || element.getAttribute('src'), request.url),
        );
    }
}

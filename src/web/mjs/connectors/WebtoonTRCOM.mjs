import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// The website has its own pages (as the WebtoonTR connector of HaruNeko reads them, on webtoontr.com)
export default class WebtoonTRCOM extends Connector {
    constructor() {
        super();
        super.id = 'webtoontrcom';
        super.label = 'WebtoonTR.NET';
        this.tags = ['webtoon', 'turkish'];
        this.url = 'https://webtoontr.com';
        this.requestOptions.headers.set('x-referer', this.url);
    }

    // a webtoon is addressed as /_/<slug>
    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [title] = await this.fetchDOM(
            request,
            'div.tanitim li.list-group-item blockquote.h3',
        );
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    async _getMangas() {
        const request = new Request(new URL('/webtoon-listesi', this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'ul.list-inline li a');
        return data.map((anchor) => ({
            id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
            title: anchor.textContent.trim(),
        }));
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'table.table tbody tr td a');
        return data.map((anchor) => {
            // "<webtoon> - <chapter>"
            const label = (anchor.querySelector('b') || anchor).textContent;
            return {
                id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                title: (label.split(' - ')[1] || label).trim(),
            };
        });
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'source.cImg');
        return data.map((image) =>
            new URL(
                (image.getAttribute('data-src') || image.getAttribute('src')).trim(),
                request.url,
            ).toString(),
        );
    }
}

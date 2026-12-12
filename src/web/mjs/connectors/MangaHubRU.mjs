import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * MangaHub.ru as the extension "Mangahub" (ru) of Keiyoushi reads it: the catalog sorted by rating, the chapters from the
 * page /chapters of a manga and the pictures from the reader.
 */
export default class MangaHubRU extends Connector {
    constructor() {
        super();
        super.id = 'mangahubru';
        super.label = 'MangaHub.RU';
        this.tags = ['manga', 'webtoon', 'russian'];
        this.url = 'https://mangahub.ru';
        this.requestOptions.headers.set('x-cookie', 'confirm_age=1');
        this.requestOptions.headers.set('x-referer', this.url);
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const dom = await this.fetchDOM(request);
        const heading = dom.querySelector('.detail-panel h1');
        const title = heading
            ? heading.textContent
            : dom.querySelector('source.cover').getAttribute('alt');
        // /title/<slug> and the pages below it
        const id = '/' + uri.pathname.split('/').filter(Boolean).slice(0, 2).join('/');
        return new Manga(this, id, title.trim());
    }

    async _getMangas() {
        const first = await this.fetchDOM(this._catalogPage(1));
        const pageCount = Math.max(
            1,
            ...[...first.querySelectorAll('.pagination a')].map(
                (link) => parseInt(link.textContent.trim()) || 1,
            ),
        );
        const rest = await inParallel(
            pagesFrom(2, pageCount),
            async (page) => this._mangasOf(await this.fetchDOM(this._catalogPage(page))),
            // the website answers two requests a second
            { concurrency: 2, perSecond: 2, wait: this.wait.bind(this) },
        );
        return [this._mangasOf(first), ...rest].flat();
    }

    _catalogPage(page) {
        const uri = new URL('/explore/sort-is-rating', this.url);
        if (page > 1) {
            uri.searchParams.set('page', page);
        }
        return new Request(uri, this.requestOptions);
    }

    _mangasOf(dom) {
        return [...dom.querySelectorAll('div.item-grid a.fw-medium')].map((element) => ({
            id: this.getRootRelativeOrAbsoluteLink(element, this.url),
            title: element.textContent.trim(),
        }));
    }

    async _getChapters(manga) {
        let uri = new URL(manga.id + '/chapters', this.url);
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(
            request,
            '.detail-items .detail-item div.align-items-center > a',
        );
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: element.text.replace(/\s+/g, ' ').trim(),
                language: '',
            };
        });
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'source.reader-viewer-img');
        return data.map((entry) =>
            this.createConnectorURI(this.getAbsolutePath(entry.dataset.src, request.url)),
        );
    }
}

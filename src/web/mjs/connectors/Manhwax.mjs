import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// ManhwaX (manhwax.pro), as the extension of Keiyoushi (en/manhwax) reads it: the pages of the list, the page of a webtoon
// with its chapters, and the images of a chapter from the API of the website, which serves them itself (`/api/img`).
export default class Manhwax extends Connector {
    constructor() {
        super();
        super.id = 'manhwax';
        super.label = 'Manhwax';
        this.tags = ['manga', 'english', 'webtoon', 'hentai'];
        this.url = 'https://manhwax.pro';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangas() {
        const mangas = [];
        for (let page = 1, next = true; next; page++) {
            const uri = new URL('/manga-list', this.url);
            if (page > 1) {
                uri.searchParams.set('page', page);
            }
            const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
            const cards = [...body.querySelectorAll('.hx-grid a.hx-card')].map((card) => ({
                id: this.getRootRelativeOrAbsoluteLink(card, this.url),
                title: (card.querySelector('.hx-title') || card).textContent.trim(),
            }));
            mangas.push(...cards);
            next = cards.length > 0 && Boolean(body.querySelector('a[rel="next"]'));
        }
        return mangas;
    }

    async _getMangaFromURI(uri) {
        const [title] = await this.fetchDOM(new Request(uri, this.requestOptions), 'h1.wt-title');
        return new Manga(this, uri.pathname.replace(/\/+$/, ''), this._title(title));
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, '.wt-chapters a.wt-ch');
        return data.map((element) => ({
            id: this.getRootRelativeOrAbsoluteLink(element, request.url),
            title: (element.querySelector('.wt-ch-t') || element).textContent.trim(),
        }));
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const [slug, number] = uri.pathname.split('/').filter(Boolean).slice(1);
        const request = new Request(
            new URL(`/api/chapter/${slug}/${number}`, this.url),
            this.requestOptions,
        );
        // the API answers the reader of the chapter
        request.headers.set('x-referer', uri.href);
        const { images } = await this.fetchJSON(request);
        return images.map((image) => {
            const link = new URL('/api/img', this.url);
            link.searchParams.set('url', image);
            return link.href;
        });
    }

    // the pages of the webtoons put "18+ " before every title
    _title(element) {
        return element.textContent.trim().replace(/^18\+\s+/, '');
    }
}

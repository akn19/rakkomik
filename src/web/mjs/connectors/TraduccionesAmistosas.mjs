import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// The website (RNCalation) has its own pages: the library, and the chapters of a comic page by page (as HaruNeko reads them)
export default class TraduccionesAmistosas extends Connector {
    constructor() {
        super();
        super.id = 'traduccionesamistosas';
        super.label = 'Traducciones Amistosas';
        this.tags = ['webtoon', 'spanish'];
        this.url = 'https://rncalation.online';
        // the website asks for the age once, and remembers the answer in this cookie
        this.requestOptions.headers.set('x-cookie', 'age_verified=1');
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [title] = await this.fetchDOM(request, 'title');
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    // the pages of a list, from the first one until one brings nothing new
    async _getPaged(link, query, extract) {
        const list = [];
        const seen = new Set();
        for (let page = 1; ; page++) {
            const request = new Request(link(page), this.requestOptions);
            const entries = (await this.fetchDOM(request, query))
                .map(extract)
                .filter((entry) => entry.id && !seen.has(entry.id) && seen.add(entry.id));
            if (!entries.length) {
                return list;
            }
            list.push(...entries);
        }
    }

    async _getMangas() {
        return this._getPaged(
            (page) => new URL(`/library?page=${page}`, this.url),
            'a.comic-card',
            (anchor) => ({
                id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                title: (anchor.querySelector('p.leading-snug') || anchor).textContent.trim(),
            }),
        );
    }

    async _getChapters(manga) {
        return this._getPaged(
            (page) => new URL(`${manga.id.replace(/\/+$/, '')}/chapters?page=${page}`, this.url),
            'a[data-chapter-label]',
            (anchor) => ({
                id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                title: anchor.dataset.chapterLabel.trim(),
            }),
        );
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div.page-img-wrap source.page-img');
        return data.map((image) =>
            this.createConnectorURI({
                url: new URL(
                    (image.dataset.fbWp || image.dataset.src || image.getAttribute('src')).trim(),
                    request.url,
                ).href,
                referer: request.url,
            }),
        );
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', payload.referer);
        const response = await fetch(request);
        const data = await this._blobToBuffer(await response.blob());
        this._applyRealMime(data);
        return data;
    }
}

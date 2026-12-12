import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * HentaiHand, as the HentaiHand extension of Keiyoushi reads it (src/all/hentaihand on the hentaihand theme of
 * keiyoushi/extensions-source, 2026-12) and HaruNeko does: everything comes from the API of the website, a comic is
 * /en/comic/<slug> (api/comics/<slug>) with one chapter, its pages are api/comics/<slug>/images.
 */
export default class HentaiHand extends Connector {
    constructor() {
        super();
        super.id = 'hentaihand';
        super.label = 'HentaiHand';
        this.tags = ['hentai', 'multi-lingual'];
        this.url = 'https://hentaihand.com';
    }

    // nothing to prepare: the API needs no cookies, and fetch() passes an anti-bot check on its own
    async _initializeConnector() {}

    async _fetchAPI(path) {
        const headers = new Headers(this.requestOptions.headers);
        headers.set('accept', 'application/json');
        headers.set('x-referer', this.url + '/');
        return this.fetchJSON(
            new Request(new URL('/api/comics/' + path, this.url), {
                ...this.requestOptions,
                headers,
            }),
        );
    }

    // `/en/comic/<slug>`: the slug
    _slugOf(path) {
        return path.split('/').filter(Boolean).pop();
    }

    async _getMangaFromURI(uri) {
        const data = await this._fetchAPI(encodeURIComponent(this._slugOf(uri.pathname)));
        return new Manga(this, '/en/comic/' + data.slug, data.title.trim());
    }

    async _getMangas() {
        throw new Error(
            'This website does not provide a manga list, please copy and paste the URL containing the images directly from your browser into HakuNeko.',
        );
    }

    async _getChapters(manga) {
        return [{ id: manga.id, title: manga.title, language: '' }];
    }

    async _getPages(chapter) {
        const data = await this._fetchAPI(encodeURIComponent(this._slugOf(chapter.id)) + '/images');
        return data.images.map((image) => image.source_url);
    }
}

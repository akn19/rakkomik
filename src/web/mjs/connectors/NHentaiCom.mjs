import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * nHentai.com, as the nHentai.com extension of Keiyoushi reads it (src/all/nhentaicom on the hentaihand theme of
 * keiyoushi/extensions-source, 2026-12) and HaruNeko does: everything comes from the API of the website, a comic is
 * api/comics/<slug> with one chapter, its pages are api/comics/<slug>/images.
 */
export default class NHentaiCom extends Connector {
    constructor() {
        super();
        super.id = 'nhentaicom';
        super.label = 'NHentai.Com';
        this.tags = ['hentai'];
        this.url = 'https://nhentai.com';
    }

    /*
     * nothing to prepare: the API needs no cookies, and fetch() passes an anti-bot check on its own (a window of the
     * website was closed before its page finished loading)
     */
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

    async _getMangas() {
        let msg =
            'This website provides a manga list that is to large to scrape, please copy and paste the URL containing the images directly from your browser into HakuNeko.';
        throw new Error(msg);
    }

    async _getChapters(manga) {
        return [Object.assign({ language: '' }, manga)];
    }

    async _getPages(chapter) {
        const data = await this._fetchAPI(encodeURIComponent(chapter.id) + '/images');
        return data.images.map((image) => image.source_url);
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.split('/').filter(Boolean).pop();
        const data = await this._fetchAPI(encodeURIComponent(slug));
        return new Manga(this, data.slug, data.title.trim());
    }
}

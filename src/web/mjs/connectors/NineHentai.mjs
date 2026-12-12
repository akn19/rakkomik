import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * 9hentai, as the NineHentai extension of Keiyoushi reads it (src/en/ninehentai of keiyoushi/extensions-source,
 * 2026-12): the website moved to 9hentai.so, a gallery is /g/<id> (api/getBookByID), its images are
 * <image_server><page>.jpg (the image server names the folder of the gallery).
 */
export default class NineHentai extends Connector {
    constructor() {
        super();
        super.id = '9hentai';
        super.label = '9hentai';
        this.tags = ['hentai', 'multi-lingual'];
        this.url = 'https://9hentai.so';
        this.links = {
            login: 'https://9hentai.so/login',
        };
    }

    // the links of the old domain still name the same galleries
    canHandleURI(uri) {
        return /^https?:\/\/(www\.)?9hentai\.(so|to)$/.test(uri.origin);
    }

    async _fetchBook(id) {
        const headers = new Headers(this.requestOptions.headers);
        headers.set('accept', 'application/json');
        headers.set('content-type', 'application/json');
        headers.set('x-referer', this.url + '/');
        const request = new Request(new URL('/api/getBookByID', this.url), {
            ...this.requestOptions,
            method: 'POST',
            body: JSON.stringify({ id: parseInt(id) }),
            headers,
        });
        const data = await this.fetchJSON(request);
        return data.results;
    }

    async _getMangaFromURI(uri) {
        const id = uri.pathname.match(/\/g\/(\d+)/)[1];
        const book = await this._fetchBook(id);
        return new Manga(this, String(book.id), book.title.trim());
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
        const book = await this._fetchBook(chapter.id);
        // the image server ends with the folder of the gallery now, it ended before it
        const folder = new RegExp(`/${book.id}/?$`).test(book.image_server)
            ? book.image_server.replace(/\/?$/, '/')
            : book.image_server.replace(/\/?$/, '/') + book.id + '/';
        return Array.from({ length: book.total_page }, (_, index) => folder + (index + 1) + '.jpg');
    }
}

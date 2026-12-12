import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// The website reads its titles from its API (api.mangak.io), as the MangakBase template of HaruNeko does
export default class MangaKio extends Connector {
    constructor() {
        super();
        super.id = 'mangakio';
        super.label = 'Manga Kio';
        this.tags = ['webtoon', 'hentai', 'english'];
        this.url = 'https://mangak.io';
        this.apiURL = 'https://api.mangak.io/';
    }

    _apiRequest(path) {
        const request = new Request(new URL(path, this.apiURL), this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        request.headers.set('accept', 'application/json');
        return request;
    }

    // a title is addressed as /<slug>; its page names its id in the props of Next.js
    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [script] = await this.fetchDOM(request, 'script#__NEXT_DATA__');
        const { initialManga } = JSON.parse(script.textContent).props.pageProps;
        return new Manga(this, String(initialManga.id), initialManga.name.trim());
    }

    async _getMangas() {
        const mangaList = [];
        // the search of the API ends at 10000 titles (200 pages of 50)
        for (let page = 1; page <= 200; page++) {
            const { data } = await this.fetchJSON(
                this._apiRequest(`./titles/search?limit=50&page=${page}`),
            );
            if (!data.items.length) {
                break;
            }
            mangaList.push(...data.items.map((item) => ({ id: item.id, title: item.name.trim() })));
            await this.wait(500);
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const { data } = await this.fetchJSON(this._apiRequest(`./titles/${manga.id}/chapters`));
        return data.chapters.map((chapter) => ({ id: chapter.id, title: chapter.name.trim() }));
    }

    async _getPages(chapter) {
        const { data } = await this.fetchJSON(
            this._apiRequest(`./titles/${chapter.manga.id}/chapters/${chapter.id}`),
        );
        return data.chapter.images.map((image) =>
            this.createConnectorURI({ url: image, referer: this.url + '/' }),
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

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class MaviManga extends Connector {
    constructor() {
        super();
        super.id = 'mavimanga';
        super.label = 'Mavi Manga';
        this.tags = ['manga', 'turkish'];
        this.url = 'https://mavimanga.com';
    }

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, 'span.mangasc-title');
        let id = uri.pathname;
        let title = data[0].textContent.trim();
        return new Manga(this, id, title);
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const mangas = await this._getMangasFromPage(page);
            // a page after the last one may repeat the last page instead of being empty
            const last = mangaList[mangaList.length - 1];
            if (mangas.length > 0 && (!last || last.id !== mangas[mangas.length - 1].id)) {
                mangaList.push(...mangas);
            } else {
                run = false;
            }
        }
        return mangaList.filter(
            (manga, index) => mangaList.findIndex((other) => other.id === manga.id) === index,
        );
    }

    async _getMangasFromPage(page) {
        const request = new Request(
            new URL(`/manga-listesi/sayfa/${page}/`, this.url),
            this.requestOptions,
        );
        const data = await this.fetchDOM(request, 'ul.manga-list li a');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.text.trim(),
            };
        });
    }

    async _getChapters(manga) {
        let request = new Request(new URL(manga.id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, 'div.mangaep-list tbody tr td:first-of-type a');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.textContent.trim(),
                language: '',
            };
        });
    }

    async _getPages(chapter) {
        let request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, 'div.viewer-cnt div#all source.img-responsive');
        return data.map((element) =>
            this.getAbsolutePath(element.dataset.src || element.getAttribute('src'), request.url),
        );
    }
}

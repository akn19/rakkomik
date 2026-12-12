import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class TRWebtoon extends Connector {
    constructor() {
        super();
        super.id = 'trwebtoon';
        super.label = 'TR Webtoon';
        this.tags = ['webtoon', 'turkish'];
        this.url = 'https://trmanga.com';
        this.links = {
            login: 'https://trmanga.com/panel/giris',
        };
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div#movie-card .movie__title');
        return new Manga(this, uri.pathname, data[0].textContent.trim());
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
        return mangaList;
    }

    async _getMangasFromPage(page) {
        const uri = new URL('/webtoon-listesi?page=' + page, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(
            request,
            'div.page-content div.card div.card-body div.table-responsive a.text-hover-primary',
        );
        return data.map((element) => {
            // the link also holds badges and notes besides the title
            element.querySelectorAll('span, div').forEach((bloat) => bloat.remove());
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.text.trim(),
            };
        });
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'table#chapters tbody tr td:first-of-type a');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                // the text from ".Bölüm" on is not part of the name (HaruNeko cuts it off as well)
                title: element.textContent
                    .replace(/\s{2,}/g, ' ')
                    .split('.Bölüm')[0]
                    .trim(),
            };
        });
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div#images source');
        return data.map((image) =>
            this.getAbsolutePath(image.dataset.src || image.getAttribute('src'), request.url),
        );
    }
}

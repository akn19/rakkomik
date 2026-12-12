import CoreView from './templates/CoreView.mjs';

export default class SundayWebry extends CoreView {
    constructor() {
        super();
        super.id = 'sundaywebry';
        super.label = 'サンデーうぇぶり (Sunday Webry)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://www.sunday-webry.com';
        // the lists of the website in its API (as the extension of Keiyoushi names them): the series and the one-shots;
        // the API leaves out the series of Yoru Sunday, they come from their page (this.path)
        this.seriesListIds = [
            '3269754496454696025',
            '3269754496454696029',
            '3269754496454696030',
            '3269754496454696040',
            '3269754496454696045',
            '3269754496454696049',
            '3269754496454696050',
            '3269754496576310217',
            '3269754496454696059',
            '3269754496400962241',
        ];
        this.path = ['/series/yoru-sunday'];
        this.queryManga = 'ul.webry-series-list li a.webry-series-item-link';
        this.queryMangaTitle = 'h4.series-title';
        this.queryPages = 'p.page-area[data-src]';
    }

    async _getMangas() {
        const mangas = await this._getMangasFromAPI(this.seriesListIds);
        for (const manga of await this._getMangasFromPage(this.path[0])) {
            if (!mangas.some((known) => known.id === manga.id)) {
                mangas.push(manga);
            }
        }
        return mangas;
    }
}

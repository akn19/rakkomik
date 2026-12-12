import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * ReManga as HaruNeko reads it (Keiyoushi has no extension for it): the version 2 of the API, which answers the list,
 * the chapters of a branch and the pictures of a chapter page by page until a page is empty.
 */
export default class ReManga extends Connector {
    constructor() {
        super();
        super.id = 'remanga';
        super.label = 'ReManga';
        this.tags = ['manga', 'webtoon', 'russian'];
        this.url = 'https://remanga.org';
        this.api = 'https://api.remanga.org/api/v2/';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _fetchAPI(endpoint) {
        const request = new Request(new URL(endpoint, this.api), this.requestOptions);
        request.headers.set('accept', 'application/json');
        return this.fetchJSON(request, 3);
    }

    async _getMangaFromURI(uri) {
        // https://remanga.org/manga/<dir>/main
        const dir = uri.pathname.split('/').filter(Boolean)[1];
        const manga = await this._fetchAPI(`titles/${dir}/`);
        return new Manga(this, manga.dir, (manga.main_name || manga.secondary_name).trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const { results } = await this._fetchAPI(
                `search/catalog/?count=30&ordering=score&page=${page}`,
            );
            const mangas = (results || []).map((item) => ({
                id: item.dir,
                title: (item.main_name || item.secondary_name).trim(),
            }));
            mangaList.push(...mangas);
            run = mangas.length > 0;
            await this.wait(500);
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const { branches } = await this._fetchAPI(`titles/${manga.id}/`);
        if (!branches || branches.length === 0) {
            return [];
        }
        const chapterList = [];
        for (let page = 1, run = true; run; page++) {
            const { results } = await this._fetchAPI(
                `titles/chapters/?branch_id=${branches[0].id}&ordering=-index&page=${page}`,
            );
            // the chapters that must be bought first cannot be read
            const chapters = (results || []).filter((item) => !item.is_paid || item.is_bought);
            chapterList.push(
                ...chapters.map((item) => ({
                    id: item.id,
                    title: `Vol. ${item.tome} Ch. ${item.chapter}${item.name ? ' - ' + item.name : ''}`,
                })),
            );
            run = results && results.length > 0;
        }
        return chapterList;
    }

    async _getPages(chapter) {
        const { pages } = await this._fetchAPI(`titles/chapters/${chapter.id}/`);
        // a page of a webtoon comes in parts (an array of pictures)
        return pages.flat().map((page) => this.createConnectorURI(page.link));
    }
}

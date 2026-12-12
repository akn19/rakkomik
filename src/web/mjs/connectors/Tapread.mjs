import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class Tapread extends Connector {
    constructor() {
        super();
        super.id = 'tapread';
        super.label = 'Tapread';
        this.tags = ['webtoon', 'english'];
        this.url = 'https://www.tapread.com';
        this.imgURL = 'https://static.tapread.com';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri.href, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.book-container div.book-info div.book-name');
        const id = uri.pathname.split('/').pop();
        return new Manga(this, id, data.pop().textContent.trim());
    }

    // the API answers with the code 200 in its data when it has a result
    async _fetchAPI(path, parameters) {
        const uri = new URL(path, this.url);
        Object.entries(parameters).forEach(([name, value]) => uri.searchParams.set(name, value));
        const data = await this.fetchJSON(new Request(uri.href, this.requestOptions));
        return data.code == 200 && data.result ? data.result : undefined;
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const result = await this._fetchAPI('/comic/moredetail', { pageNo: page });
            const mangas = result
                ? result.moreDetailList.map((entry) => ({
                      id: entry.comicId,
                      title: entry.comicName.trim(),
                  }))
                : [];
            mangaList.push(...mangas);
            run = mangas.length > 0;
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const result = await this._fetchAPI('/comic/contents', { comicId: manga.id });
        return result
            ? result.chapterList.map((entry) => ({
                  id: entry.chapterId,
                  title: entry.chapterNo + ' - ' + entry.chapterName,
                  language: '',
              }))
            : [];
    }

    async _getPages(chapter) {
        const result = await this._fetchAPI('/comic/chapter', {
            comicId: chapter.manga.id,
            chapterId: chapter.id,
        });
        return result
            ? result.imgList.map((entry) =>
                  this.getAbsolutePath(entry.imgUrl /* imgWebpUrl */, this.imgURL),
              )
            : [];
    }
}

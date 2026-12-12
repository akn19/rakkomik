import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Naver Webtoon, as HaruNeko (NaverBase) and the Naver Comic extension of Keiyoushi (src/ko/navercomic) read it: the
 * webtoons of the week, the title and the chapters come from the API of comic.naver.com, the pages from the viewer of
 * the chapter. The mangas are kept as their titleId, the chapters as their number (`no`).
 */
export default class Naver extends Connector {
    constructor() {
        super();
        super.id = 'naver';
        super.label = '네이버 웹툰 (Naver Webtoon)';
        this.tags = ['webtoon', 'korean'];
        this.url = 'https://comic.naver.com';
        this.apiURL = 'https://comic.naver.com/api/';
        this.links = {
            login: 'https://nid.naver.com/nidlogin.login',
        };
        // the image host answers only requests that come from the website
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:m\.)?comic\.naver\.com$/.test(uri.origin);
    }

    async _fetchAPI(endpoint) {
        return this.fetchJSON(new Request(new URL(endpoint, this.apiURL), this.requestOptions));
    }

    async _getMangaFromURI(uri) {
        const id = uri.searchParams.get('titleId');
        const data = await this._fetchAPI(`article/list/info?titleId=${id}`);
        return new Manga(this, id, data.titleName.trim());
    }

    // the webtoons that are published now, one list for every day of the week (HaruNeko)
    async _getMangas() {
        const { titleListMap } = await this._fetchAPI('webtoon/titlelist/weekday');
        const seen = new Set();
        return Object.values(titleListMap)
            .flat()
            .map((manga) => ({ id: String(manga.titleId), title: manga.titleName.trim() }))
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const chapterList = [];
        for (let page = 1; page;) {
            const data = await this._fetchAPI(`article/list?titleId=${manga.id}&page=${page}`);
            // the chapters that have to be bought cannot be read (HaruNeko)
            chapterList.push(
                ...data.articleList
                    .filter((chapter) => !chapter.charge)
                    .map((chapter) => ({ id: chapter.no, title: chapter.subtitle.trim() })),
            );
            // the API names the next page, 0 after the last one (Keiyoushi)
            page = data.pageInfo && data.pageInfo.nextPage !== page ? data.pageInfo.nextPage : 0;
        }
        return chapterList;
    }

    async _getPages(chapter) {
        const uri = new URL(
            `/webtoon/detail?titleId=${chapter.manga.id}&no=${chapter.id}`,
            this.url,
        );
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        const images = [...dom.querySelectorAll('.wt_viewer source')].map(
            (image) => image.getAttribute('src') || '',
        );
        // older chapters are shown as a list of images that are loaded later (Keiyoushi)
        const pages = images.length
            ? images
            : [...dom.querySelectorAll('.toon_view_lst source.toon_image')].map(
                  (image) => image.getAttribute('data-src') || image.getAttribute('src') || '',
              );
        return pages.filter(Boolean).map((page) => new URL(page, uri).href);
    }
}

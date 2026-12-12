import SpeedBinb from './templates/SpeedBinb.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * MangaPlaza: the list from the results of the search, the chapters from the API of a title, and the pages from the API of
 * its SpeedBinb reader (as the extension of Keiyoushi, en/mangaplaza).
 */
export default class MangaPlaza extends SpeedBinb {
    constructor() {
        super();
        super.id = 'mangaplaza';
        super.label = 'MangaPlaza';
        this.tags = ['manga', 'english'];
        this.url = 'https://mangaplaza.com';
        this.baseURL = 'https://reader.mangaplaza.com/speedreader';
        this.links = {
            login: 'https://mangaplaza.com/login',
        };
        this.apiURL = new URL('/api/', this.url);
        this.requestOptions.headers.set('x-cookie', 'mp_over18_agreement=ON');
    }

    async _getMangaFromURI(uri) {
        const results = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            '#_title_nm, .detailBlock h1',
        );
        const id = uri.pathname.split('/')[2];
        const title = results[0].textContent.replace(/^<.*>/, '').trim();
        return new Manga(this, id, title);
    }

    _searchRequest(page) {
        const uri = new URL('/searchresult', this.url);
        uri.searchParams.set('fre', '');
        uri.searchParams.set('page', page);
        return new Request(uri, this.requestOptions);
    }

    _mangasOf(dom) {
        return [...dom.querySelectorAll('ul.listBox > li .titleName a')].map((element) => ({
            id: new URL(element.getAttribute('href'), this.url).pathname.split('/')[2],
            title: element.textContent.replace(/^<.*>/, '').trim(),
        }));
    }

    async _getMangas() {
        const first = await this.fetchDOM(this._searchRequest(1));
        const mangas = this._mangasOf(first);
        // the pager names the last page: the others are asked for a few at a time
        const last = Math.max(
            0,
            ...[...first.querySelectorAll('.pager li a')]
                .map((element) => parseInt(element.textContent.trim()))
                .filter((page) => !isNaN(page)),
        );
        if (last > 1) {
            const pages = await inParallel(
                pagesFrom(2, last),
                async (page) => this._mangasOf(await this.fetchDOM(this._searchRequest(page))),
                { concurrency: 3, wait: this.wait.bind(this) },
            );
            mangas.push(...pages.flat());
        } else {
            let dom = first;
            for (let page = 2; dom.querySelector('.pager li.selected + li a'); page++) {
                dom = await this.fetchDOM(this._searchRequest(page));
                mangas.push(...this._mangasOf(dom));
            }
        }
        // a title can be on two pages when the list changes while it is read
        const ids = new Set();
        return mangas.filter((manga) => !ids.has(manga.id) && ids.add(manga.id));
    }

    _contentListRequest(mangaId, page) {
        const uri = new URL('title/content_list', this.apiURL);
        uri.searchParams.set('title_id', mangaId);
        uri.searchParams.set('order', 'down');
        uri.searchParams.set('page', page);
        return new Request(uri, this.requestOptions);
    }

    async _getChapters(manga) {
        const { data: first } = await this.fetchJSON(this._contentListRequest(manga.id, 1));
        const lastPage = Math.max(
            1,
            ...[...this.createDOM(first.html_page).querySelectorAll('a[data-page]')]
                .map((element) => parseInt(element.dataset.page))
                .filter((page) => !isNaN(page)),
        );
        const others = await inParallel(
            pagesFrom(2, lastPage),
            async (page) => (await this.fetchJSON(this._contentListRequest(manga.id, page))).data,
            { concurrency: 3, wait: this.wait.bind(this) },
        );
        return [first, ...others].flatMap((data) =>
            [
                ...this.createDOM(data.html_content).querySelectorAll(
                    'ul.detailBox > li:not(:has(.nextUpdateBlock))',
                ),
            ].map((element) => this._chapterOf(element, manga.id)),
        );
    }

    _chapterOf(element, mangaId) {
        const isLocked = !element.querySelector(
            '.btnBox a[href*="/reader/"]:not([href*="/preview/"])',
        );
        const isPreview = isLocked && !!element.querySelector('.btnBox a[href*="/preview/"]');
        const contentId = element.id.replace(/^_content_area_/, '');
        let prefix = '';
        if (isLocked) {
            prefix = isPreview ? '🔒 (Preview) ' : '🔒 ';
        }
        const titleElement = element.querySelector('.titleName');
        // the id keeps the shape of the earlier versions (a query of the reader), so that the chapters stay known
        const u0 = isPreview ? 1 : 0;
        const u1 = encodeURIComponent(
            `${this.url}/title/${mangaId}/?order=up&content_id=${contentId}`,
        );
        return {
            id: `?cid=${contentId}&u0=${u0}&u1=${u1}`,
            title: prefix + (titleElement ? titleElement.textContent.trim() : contentId),
        };
    }

    async _getPages(chapter) {
        const query = new URL(chapter.id, this.baseURL).searchParams;
        const contentInfo = new URL('https://reader.mangaplaza.com/sws/apis/bibGetCntntInfo.php');
        contentInfo.searchParams.set('u0', query.get('u0') === '1' ? '1' : '0');
        contentInfo.searchParams.set('u1', this.url);
        const pages = await this._getPagesFromContentInfo(contentInfo, query.get('cid'));
        if (pages.length === 0) {
            throw new Error(
                `"${chapter.title}" is not free on ${this.label}: it needs a login and a purchase.`,
            );
        }
        return pages;
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class WebNovel extends Connector {
    constructor() {
        super();
        super.id = 'webnovel';
        super.label = 'Webnovel Comics';
        this.tags = ['webtoon', 'english'];
        this.url = 'https://www.webnovel.com';
        this.apiURL = this.url + '/go/pcm';
        this.token = '';
    }

    async _initializeConnector() {
        // every request of the API names the token of the cookie `_csrfToken`, which the website sets on its first visit
        const uri = new URL(this.url);
        const request = new Request(uri.href, this.requestOptions);
        this.token = await Engine.Request.fetchUI(
            request,
            `new Promise( resolve => resolve( ( decodeURIComponent( document.cookie ).match( /(?:^|;\\s*)_csrfToken=([^;]+)/ ) || [] )[1] || '' ) )`,
        );
    }

    async _fetchAPI(path, parameters) {
        const uri = new URL(this.apiURL + path);
        Object.entries(parameters).forEach(([name, value]) => uri.searchParams.set(name, value));
        uri.searchParams.set('_csrfToken', this.token);
        const request = new Request(uri, this.requestOptions);
        const { code, msg, data } = await this.fetchJSON(request);
        if (code !== 0 || !data) {
            throw new Error(`${this.label}: ${msg || 'error ' + code}`);
        }
        return data;
    }

    async _getMangaFromURI(uri) {
        // /comic/<slug>_<id>, or only the id
        const [directory, segment] = uri.pathname.split('/').filter(Boolean);
        const id = directory === 'comic' && segment ? segment.split('_').pop() : '';
        if (!/^\d+$/.test(id)) {
            throw new Error('The link does not name a comic of ' + this.label);
        }
        const data = await this._fetchAPI('/comic/getComicDetailPage', { comicId: id });
        return new Manga(this, id, data.comicInfo.comicName.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const data = await this._fetchAPI('/category/categoryAjax', {
                categoryType: 2,
                pageIndex: page,
                categoryId: 0,
                bookStatus: 0,
                orderBy: 1,
            });
            const items = data.items || data.comicItems || [];
            mangaList.push(...items.map((manga) => ({ id: manga.bookId, title: manga.bookName })));
            run = items.length > 0 && data.isLast === 0;
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const data = await this._fetchAPI('/comic/getChapterList', { comicId: manga.id });
        return (
            data.comicChapters
                // chapters of a tier above the one of the user are not shown at all
                .filter((chapter) => chapter.userLevel >= chapter.chapterLevel)
                .map((chapter) => {
                    const locked =
                        (chapter.isVip !== 0 || chapter.price !== 0) && chapter.isAuth !== 1;
                    return {
                        id: chapter.chapterId,
                        title:
                            (locked ? '\u{1F512} ' : '') +
                            chapter.chapterIndex +
                            ' : ' +
                            chapter.chapterName,
                        language: '',
                    };
                })
                .reverse()
        );
    }

    async _getPages(chapter) {
        // a large width gets the largest image the website has (the links of the images expire after ten minutes)
        const data = await this._fetchAPI('/comic/getContent', {
            comicId: chapter.manga.id,
            chapterId: chapter.id,
            width: 9999,
        });
        return data.chapterInfo.chapterPage.map((page) => this.getAbsolutePath(page.url, this.url));
    }
}

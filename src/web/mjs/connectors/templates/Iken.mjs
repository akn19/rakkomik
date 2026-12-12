import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';

// how many chapters a request of the list of chapters takes
const CHAPTERS_PER_PAGE = 1000;

// Theme: Iken (read as the Iken multisrc of Keiyoushi reads it)
export default class Iken extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = [];
        this.url = undefined;
        this.apiPath = '/api';
        // the API of the website, when it is not on the website itself (most of the theme: `https://api.<host>/api/`)
        this.apiURL = undefined;
        // the list of the API also names novels as comics: the ids of the novels leave them out
        this.hideNovelsListedAsComics = false;
    }

    _apiRequest(path) {
        const base = this.apiURL || new URL(this.apiPath.replace(/\/*$/, '/'), this.url).href;
        const request = new Request(new URL(path, base), this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        return request;
    }

    async _getMangas() {
        const novels = this.hideNovelsListedAsComics ? await this._getNovelIds() : new Set();
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const { posts, totalCount } = await this.fetchJSON(
                this._apiRequest(`query?page=${page}&perPage=1000`),
            );
            mangaList.push(
                ...posts
                    .filter((manga) => !this._isNovel(manga) && !novels.has(manga.id))
                    .map((manga) => ({ id: manga.id, title: manga.postTitle.trim() })),
            );
            run = posts.length > 0 && (totalCount === undefined || totalCount > page * 1000);
        }
        return mangaList;
    }

    _isNovel(manga) {
        return manga.isNovel === true || String(manga.seriesType).toLowerCase() === 'novel';
    }

    async _getNovelIds() {
        const ids = new Set();
        for (let page = 1, run = true; run; page++) {
            const { novelPosts, novelTotalCount } = await this.fetchJSON(
                this._apiRequest(`posts?page=${page}&perPage=100`),
            );
            novelPosts.forEach((novel) => ids.add(novel.id));
            run = novelPosts.length > 0 && ids.size < novelTotalCount;
        }
        return ids;
    }

    async _getChapters(manga) {
        const chapterList = await this._getChaptersOfManga(manga.id);
        return chapterList.map((chapter) => {
            const locked =
                chapter.isLocked === true ||
                chapter.isTimeLocked === true ||
                (chapter.chapterPurchased === false && Boolean(chapter.price));
            return {
                id: JSON.stringify({
                    series: chapter.series,
                    chapter: chapter.slug,
                    paywalled: chapter.isLocked,
                    accessible: chapter.isAccessible,
                }),
                title:
                    (locked ? '🔒 ' : '') +
                    `Chapter ${chapter.number} ${chapter.title || ''}`.trim(),
            };
        });
    }

    async _getChaptersFromPage(mangaId, page) {
        const { post } = await this.fetchJSON(
            this._apiRequest(
                `chapters?postId=${mangaId}&skip=${page * CHAPTERS_PER_PAGE}&take=${CHAPTERS_PER_PAGE}&order=desc&userid=`,
            ),
        );
        // the chapters do not always name their series: the post of the list does
        return post.chapters.map((chapter) => ({
            ...chapter,
            series: (chapter.mangaPost && chapter.mangaPost.slug) || post.slug,
        }));
    }

    async _getPages(chapter) {
        const id = JSON.parse(chapter.id);
        if (id.accessible === false) {
            throw new Error('The chapter is marked as not accessible.');
        }
        // the id of a chapter names it by its slug: the API wants its number
        const chapters = await this._getChaptersOfManga(chapter.manga.id);
        const entry = chapters.find((item) => item.slug === id.chapter);
        if (!entry) {
            throw new Error(`"${chapter.title}" is no longer listed on ${this.label}.`);
        }
        const { chapter: data } = await this.fetchJSON(
            this._apiRequest(`chapter?chapterId=${entry.id}`),
        );
        if (data.isShortLinkLocked) {
            throw new Error('Chapter locked (short link)');
        }
        if (data.isLockedByCoins || (id.paywalled && !data.images.length)) {
            throw new Error('Chapter is paywalled. Please login.');
        }
        if (data.isPermanentlyLocked) {
            throw new Error('Chapter permanently locked');
        }
        return data.images
            .map((image, index) => ({
                ...image,
                order: image.order ?? Number.MAX_SAFE_INTEGER,
                index,
            }))
            .sort((a, b) => a.order - b.order || a.index - b.index)
            .map((image) => image.url.replace(/ /g, '%20'));
    }

    async _getChaptersOfManga(mangaId) {
        const chapterList = [];
        for (let page = 0, run = true; run; page++) {
            const chapters = await this._getChaptersFromPage(mangaId, page);
            chapterList.push(...chapters);
            run = chapters.length >= CHAPTERS_PER_PAGE;
        }
        return chapterList;
    }

    async _getMangaFromURI(uri) {
        // `/series/<slug>`
        const slug = uri.pathname.split('/')[2];
        const { post } = await this.fetchJSON(this._apiRequest(`post?postSlug=${slug}`));
        return new Manga(this, post.id, post.postTitle.trim());
    }
}

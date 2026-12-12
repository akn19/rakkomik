import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';

export default class HeanCms extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.url = undefined;
        this.api = undefined;
        this.path = '';
        this.novelContentQuery = 'div#reader-container';
        // the delay [ms] between two requests to the API (some websites only answer one request per second)
        this.throttle = 0;
    }

    /**
     * A request to the API, sent from the website as its own pages do.
     */
    async _fetchAPI(path) {
        const request = new Request(new URL(this.api + path), this.requestOptions);
        request.headers.set('x-referer', new URL(this.url).href);
        request.headers.set('accept', 'application/json, text/plain, */*');
        if (this.throttle) {
            await this.wait(this.throttle);
        }
        return this.fetchJSON(request);
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.split('/')[2];
        const { title, series_slug, id } = await this._fetchAPI(`/series/${slug}`);
        return new Manga(
            this,
            JSON.stringify({
                id: id,
                slug: series_slug,
            }),
            title,
        );
    }

    async _getMangas() {
        // the API lists either the series for adults only or the others only (older versions of it ignore the flag)
        const mangaList = [];
        for (const adult of [true, false]) {
            for (let page = 1, run = true; run; page++) {
                const { mangas, last } = await this._getMangasFromPage(page, adult);
                mangaList.push(...mangas);
                run = mangas.length > 0 && page < last;
            }
        }
        const seen = new Set();
        return mangaList.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getMangasFromPage(page, adult) {
        const params = new URLSearchParams({
            query_string: '',
            status: 'All',
            order: 'asc',
            orderBy: 'title',
            page: page,
            perPage: 100,
            tags_ids: '[]',
            adult: adult,
        });
        const { data, meta } = await this._fetchAPI('/query?' + params.toString());
        return {
            mangas: (data || []).map((manga) => {
                return {
                    id: JSON.stringify({ id: manga.id, slug: manga.series_slug }),
                    title: manga.title,
                };
            }),
            // the last page is given since the API pages its answers, before that an empty page ended the list
            last: meta && meta.last_page ? meta.last_page : Infinity,
        };
    }

    async _getChapters(manga) {
        let chapterList = await this.getchaptersV2(manga);
        if (chapterList.length == 0) chapterList = await this.getchaptersV1(manga);
        return chapterList;
    }

    // the chapters of the series of the older API, grouped by seasons
    async getchaptersV1(manga) {
        try {
            const slug = JSON.parse(manga.id).slug;
            const { seasons } = await this._fetchAPI(`/series/${slug}`);
            const chapterList = [];
            seasons.map((season) =>
                season.chapters.map((chapter) => {
                    chapterList.push({
                        id: JSON.stringify({
                            id: chapter.id,
                            slug: chapter.chapter_slug,
                        }),
                        title: `${seasons.length > 1 ? 'S' + season.index : ''} ${chapter.chapter_name} ${chapter.chapter_title || ''}`.trim(),
                    });
                }),
            );
            return chapterList;
        } catch {
            return [];
        }
    }

    // the chapters of the series page by page; paid chapters (they need the login of the API) and the ones that are not out yet are left out
    async getchaptersV2(manga) {
        const mangaid = JSON.parse(manga.id);
        const now = Date.now();
        const chapterList = [];
        try {
            for (let page = 1, run = true; run; page++) {
                const { data, meta } = await this._fetchAPI(
                    `/chapter/query?page=${page}&perPage=1000&series_id=${mangaid.id}`,
                );
                chapterList.push(
                    ...(data || [])
                        .filter((chapter) => !chapter.price || chapter.price <= 0)
                        .filter((chapter) => !(Date.parse(chapter.created_at) > now))
                        .map((chapter) => {
                            return {
                                id: JSON.stringify({
                                    slug: chapter.chapter_slug,
                                    id: chapter.id,
                                }),
                                title: `${chapter.chapter_name} ${chapter.chapter_title || ''}`.trim(),
                            };
                        }),
                );
                run = Boolean(data && data.length && meta && meta.current_page < meta.last_page);
            }
        } catch {
            if (!chapterList.length) {
                return [];
            }
        }
        return chapterList;
    }

    async _getPages(chapter) {
        const chapterid = JSON.parse(chapter.id);
        const mangaid = JSON.parse(chapter.manga.id);
        const data = await this._fetchAPI(`/chapter/${mangaid.slug}/${chapterid.slug}`);
        const content = data.chapter || {};

        // check if novel
        if ((content.chapter_type || '').toLowerCase() === 'novel') {
            return await this._getNovel(mangaid.slug, chapterid.slug);
        }

        // the older API gives the images in `data`, the newer one in `chapter_data` (also with a paywall, when bought)
        const chapterData = content.chapter_data || {};
        const listImages = Array.isArray(data.data)
            ? data.data
            : chapterData.images || (chapterData.files || []).map((file) => file.url);
        if (!listImages || !listImages.length) {
            if (data.paywall) {
                throw new Error(`${chapter.title} is paywalled. Please login.`);
            }
            return [];
        }
        return listImages.map((image) => {
            let link = this.computePageUrl(image, content.storage);
            link = this.DeProxifyStatically(link);
            return this.createConnectorURI(link);
        });
    }

    computePageUrl(image, storage) {
        if (/^https?:\/\//.test(image)) {
            return new URL(image).href;
        }
        switch (storage) {
            case 's3':
                return new URL(image).href;
            default:
                return new URL(this.api + '/' + image.replace(/^\/+/, '')).href;
        }
    }

    async _getNovel(seriesId, chapterId) {
        const uri = new URL(`/series/${seriesId}/${chapterId}`, this.url);
        const request = new Request(uri, this.requestOptions);
        return [await Engine.Request.fetchNovel(request, this.novelContentQuery)];
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload, this.requestOptions);
        request.headers.set('x-referer', this.url);
        const response = await fetch(request);
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }

    // copy pasted from https://github.com/manga-download/haruneko/blob/master/web/src/engine/transformers/ImageLinkDeProxifier.ts
    DeProxifyStatically(uri) {
        const url = uri
            .replace(/cdn\.statically\.io\/img\/(bacakomik\/)?/, '')
            .replace(/\/(w=\d+|h=\d+|q=\d+|f=auto)(,(w=\d+|h=\d+|q=\d+|f=auto))*\//, '/');
        return new URL(url).href;
    }
}

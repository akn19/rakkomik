import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Page Kakao, as HaruNeko reads it (Kakaopage.ts): the series, its chapters and the images of a chapter come from the
 * REST API of bff-page.kakao.com, which took the place of the GraphQL API of page.kakao.com. Only the chapters that
 * can be read without buying them have images.
 */
export default class kakaopage extends Connector {
    constructor() {
        super();
        super.id = 'kakaopage';
        super.label = 'Page Kakao (카카오페이지) ';
        this.tags = ['webtoon', 'manga', 'korean'];
        this.url = 'https://page.kakao.com';
        this.apiURL = 'https://bff-page.kakao.com/api/gateway/api/';
        this.requestOptions.headers.set('x-origin', this.url);
        this.requestOptions.headers.set('x-referer', this.url);
    }

    async _fetchAPI(endpoint) {
        return this.fetchJSON(new Request(new URL(endpoint, this.apiURL), this.requestOptions));
    }

    // `/content/<id>` (or the old `?seriesId=<id>`): the series
    async _getMangaFromURI(uri) {
        const match = uri.pathname.match(/\/content\/(\d+)/);
        const id =
            uri.searchParams.get('seriesId') ||
            (match ? match[1] : uri.pathname.split('/').filter(Boolean).pop());
        const { result } = await this._fetchAPI(`v1/content/overview?series_id=${id}`);
        return new Manga(this, id, result.content.title.trim());
    }

    async _getMangas() {
        let msg =
            'This website does not provide a manga list, please copy and paste the URL containing the images directly from your browser into HakuNeko.';
        throw new Error(msg);
    }

    async _getChapters(manga) {
        const { result } = await this._fetchAPI(
            `v2/content/product/list?series_id=${manga.id}&cursor_index=0&window_size=9999`,
        );
        return result.list
            .map(({ item }) => ({
                id: item.product_id,
                title: item.title.replace(manga.title, '').trim() || item.title.trim(),
            }))
            .reverse();
    }

    async _getPages(chapter) {
        try {
            const data = await this._fetchAPI(
                `v1/viewer/data?series_id=${chapter.manga.id}&product_id=${chapter.id}`,
            );
            return data.viewer_data.imageDownloadData.files.map((page) => page.secureUrl);
        } catch (error) {
            throw new Error('Chapter is protected ' + error);
        }
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class WeebCentral extends Connector {
    constructor() {
        super();
        super.id = 'weebcentral';
        super.label = 'Weeb Central';
        this.tags = ['manga', 'manhua', 'manhwa', 'english'];
        this.url = 'https://weebcentral.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');
        // the website answers one request every two seconds (the limit Keiyoushi keeps to)
        this.throttle = 2000;
    }

    async _getMangaFromURI(uri) {
        // a link to a chapter or to a page of the series: the series is /series/<id>/<slug>
        const [, id, slug] = uri.pathname.match(/^\/series\/([^/]+)\/([^/]+)/) || [];
        const path = id ? `/series/${id}/${slug}` : uri.pathname;
        const request = new Request(new URL(path, this.url), this.requestOptions);
        const [title] = await this.fetchDOM(request, 'meta[property="og:title"]');
        return new Manga(this, path, title.content.split('|').shift().trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 0, run = true; run; page++) {
            const started = Date.now();
            const { mangas, more } = await this._getMangasFromPage(page);
            mangaList.push(...mangas);
            run = more && mangas.length > 0;
            if (run) {
                await this.wait(Math.max(0, this.throttle - (Date.now() - started)));
            }
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        // the API ignores `limit`: it always answers 32 series
        const limit = 32;
        const uri = new URL('/search/data', this.url);
        uri.search = new URLSearchParams({
            text: '',
            sort: 'Alphabet',
            order: 'Ascending',
            official: 'Any',
            anime: 'Any',
            adult: 'Any',
            limit: limit,
            offset: page * limit,
            display_mode: 'Full Display',
        }).toString();
        const request = new Request(uri, this.requestOptions);
        const dom = await this.fetchDOM(request);
        const mangas = [...dom.querySelectorAll('article > section > a')].map((element) => {
            const title = element.querySelector('div:not([class]):last-child');
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: (title || element).textContent.trim(),
            };
        });
        // the button loads the next page
        return { mangas, more: !!dom.querySelector('button') };
    }

    async _getChapters(manga) {
        const match = manga.id.match(/(\/series\/[^/]+)/);
        const serieId = match ? match[1] : manga.id;
        const uri = new URL(serieId + '/full-chapter-list', this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div[x-data] > a');
        return data.map((element) => {
            const title = element.querySelector('span.flex > span');
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: (title || element).textContent.trim(),
                language: '',
            };
        });
    }

    async _getPages(chapter) {
        const chapterId = chapter.id.replace(/\/$/, '');
        const uri = new URL(chapterId + '/images', this.url);
        uri.searchParams.set('is_prev', 'False');
        uri.searchParams.set('reading_style', 'long_strip');
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'section[x-data~="scroll"] > source');
        return data.map((element) =>
            this.createConnectorURI(this.getAbsolutePath(element, request.url)),
        );
    }
}

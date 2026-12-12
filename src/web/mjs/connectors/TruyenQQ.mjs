import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class TruyenQQ extends Connector {
    constructor() {
        super();
        super.id = 'truyenqq';
        super.label = 'TruyenQQ';
        this.tags = ['manga', 'webtoon', 'vietnamese'];
        this.url = 'https://truyenqqko.com';
        this.requestOptions.headers.set('x-referer', this.url);
        this.config = {
            throttle: {
                label: 'Throttle Requests [ms]',
                description:
                    'Enter the timespan in [ms] to delay consecuitive HTTP requests when fetching manga list',
                input: 'numeric',
                min: 1000,
                max: 7500,
                value: 2000,
            },
        };
    }
    async _getMangaFromURI(uri) {
        // a link of a chapter (/truyen-tranh/<manga slug>-chap-<n>) names its manga too
        const slug = uri.pathname.split('/').filter(Boolean)[1] || '';
        const chapter = slug.match(/^(.+-\d+)-chap-.+$/);
        const id = chapter ? '/truyen-tranh/' + chapter[1] : uri.pathname;
        const request = new Request(new URL(id, this.url), this.requestOptions);
        const title = await this.fetchDOM(request, 'h1');
        return new Manga(this, id, title[0].textContent.trim());
    }

    /*
     * The list of the latest updates, page after page, as the TruyenQQ extension of Keiyoushi reads it (src/vi/truyenqq
     * of keiyoushi/extensions-source, 2026-12): /truyen-moi-cap-nhat, then /truyen-moi-cap-nhat/trang-<n>, as long as
     * the pager has a next page. Keiyoushi asks the website at most once in 2 seconds.
     */
    async _getMangas() {
        const mangaList = [];
        for (let page = 1, more = true; more; page++) {
            const path = '/truyen-moi-cap-nhat' + (page > 1 ? '/trang-' + page : '');
            const dom = await this.fetchDOM(
                new Request(new URL(path, this.url), this.requestOptions),
            );
            const mangas = [...dom.querySelectorAll('ul.grid > li .book_info .qtip a')].map(
                (element) => ({
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: element.textContent.trim(),
                }),
            );
            mangaList.push(...mangas);
            more =
                mangas.length > 0 &&
                !!dom.querySelector('.page_redirect > a:nth-last-child(2) > p:not(.active)');
            if (more) {
                await this.wait(this.config.throttle.value);
            }
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.works-chapter-list div.works-chapter-item');
        return data
            .filter((item) => item.querySelector('a'))
            .map((item) => ({
                id: this.getRootRelativeOrAbsoluteLink(item.querySelector('a'), this.url),
                title: [...item.querySelectorAll('a')]
                    .map((element) => element.textContent.trim())
                    .join(' ')
                    .trim(),
            }));
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.page-chapter source');
        return (
            data
                // the lazy images name the picture in data-original, the others in src (Keiyoushi reads src)
                .map((element) => element.dataset['original'] || element.getAttribute('src') || '')
                .filter((link) => link && !link.includes('stress.gif'))
                .map((link) =>
                    this.createConnectorURI({
                        url: this.getAbsolutePath(link.trim(), request.url),
                    }),
                )
        );
    }

    async _handleConnectorURI(payload) {
        let request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', this.url);
        let response = await fetch(request);
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }
}

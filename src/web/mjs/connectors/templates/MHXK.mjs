import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../../engine/Parallel.mjs';

// the largest page of the list of the API
const PAGE_SIZE = 48;

// the websites of the 321mh cloud service (KanMan), read as the Kanman extension of Keiyoushi reads them
export default class MHXK extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = [];
        this.url = 'http://www.mhxk.com';

        this.queryMangaTitle = 'div.description h1.title, h1.title';
        // customer specific information of the service (the API of the website no longer asks for it)
        this.product = {
            id: 0,
            name: '',
            platform: 'pc',
        };
    }

    // the API and the pages answer plain requests: no window has to open the website first
    async _initializeConnector() {}

    async _getMangaFromURI(uri) {
        // the address of a manga is `/<comic id>/`
        const id = uri.pathname.split('/').find((segment) => segment);
        const [data] = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            this.queryMangaTitle,
        );
        return new Manga(this, id, data.textContent.trim());
    }

    _createCustomerURI(endpoint) {
        return new URL('/api' + endpoint, this.url);
    }

    _xhrRequest(uri, referer) {
        const request = new Request(uri, this.requestOptions);
        request.headers.set('x-requested-with', 'XMLHttpRequest');
        request.headers.set('x-referer', referer || this.url + '/');
        return request;
    }

    async _getMangas() {
        // the listing of the website names its last page; removed series leave empty pages in between
        const pages = await this.fetchDOM(
            new Request(new URL('/sort/all.html', this.url), this.requestOptions),
            'div.J_pages a',
        );
        const last = Math.max(
            1,
            ...pages.map((element) => parseInt(element.textContent.trim(), 10) || 0),
        );
        const lists = await inParallel(
            pagesFrom(1, last),
            async (page) => {
                const uri = this._createCustomerURI('/getsortlist/');
                uri.searchParams.set('orderby', 'click');
                uri.searchParams.set('search_key', '');
                uri.searchParams.set('page', page);
                uri.searchParams.set('size', PAGE_SIZE);
                const { data } = await this.fetchJSON(this._xhrRequest(uri));
                return (data && data.data) || [];
            },
            { concurrency: 4, perSecond: 4, wait: (ms) => this.wait(ms) },
        );
        const seen = new Set();
        return lists
            .flat()
            .map((manga) => ({ id: String(manga.comic_id), title: manga.comic_name.trim() }))
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        // unlike the API (and the mobile website), the page of the manga also lists the paid chapters, with a lock
        const uri = new URL(`/${manga.id}/`, this.url);
        const items = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            '#j_chapter_list > li.item',
        );
        return items
            .map((item) => {
                const link = item.querySelector('a');
                const name = item.querySelector('p.name');
                if (!link || !name) {
                    return undefined;
                }
                const title = name.textContent.trim();
                return {
                    // the id of the chapter is the name of its page (`/<comic id>/<chapter newid>.html`)
                    id: link
                        .getAttribute('href')
                        .split('/')
                        .filter(Boolean)
                        .pop()
                        .replace(/\.html$/, ''),
                    title: item.classList.contains('lock') ? `🔒 ${title}` : title,
                    language: '',
                };
            })
            .filter(Boolean)
            .reverse();
    }

    async _getPages(chapter) {
        const uri = this._createCustomerURI('/getchapterinfov2');
        uri.searchParams.set('comic_id', chapter.manga.id);
        uri.searchParams.set('chapter_newid', chapter.id);
        const referer = new URL(`/${chapter.manga.id}/${chapter.id}.html`, this.url).href;
        // the links of the images are signed for an hour: they are always asked for again
        const { data } = await this.fetchJSON(this._xhrRequest(uri, referer));
        const images =
            (data && data.current_chapter && data.current_chapter.chapter_img_list) || [];
        if (!images.length) {
            throw new Error(`"${chapter.title}" is locked on ${this.label}.`);
        }
        return images;
    }
}

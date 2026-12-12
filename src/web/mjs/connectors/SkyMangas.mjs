import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

// Sky Mangas (skymangas.com), as the extension of Keiyoushi (es/skymangas) reads it: everything comes from the API of the
// website (api.skymangas.com), which answers 100 requests a minute. A manga is its slug, a chapter the slug of its manga
// and its number; the covers and the images are paths on the host of the API.
const API_ROOT = 'https://api.skymangas.com';
const API = API_ROOT + '/api/v1/';
// the requests that start in a second (keiyoushi: 90 a minute)
const PACE = 1.5;

export default class SkyMangas extends Connector {
    constructor() {
        super();
        super.id = 'skymangas';
        super.label = 'Sky Mangas';
        this.tags = ['webtoon', 'spanish'];
        this.url = 'https://skymangas.com';
        this.links = {
            login: 'https://skymangas.com/login/',
        };
    }

    async _getMangaFromURI(uri) {
        // a manga (/manhua/<slug>) or one of its chapters (/leer/<slug>/<number>)
        const slug = uri.pathname.split('/').filter(Boolean)[1];
        const { data } = await this._fetchAPI(`manhuas/${encodeURIComponent(slug)}`);
        return new Manga(this, data.slug, data.title.trim());
    }

    async _getMangas() {
        const page = async (number) => {
            const uri = new URL('manhuas/search', API);
            uri.searchParams.set('sort', 'alpha');
            uri.searchParams.set('availability', 'readable');
            uri.searchParams.set('page', number);
            uri.searchParams.set('perPage', 24);
            return this._fetchAPI(uri);
        };
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.meta.totalPages), page, {
            concurrency: 2,
            perSecond: PACE,
        });
        return [first, ...rest]
            .flatMap((result) => result.data)
            .map((manga) => ({ id: manga.slug, title: manga.title.trim() }));
    }

    async _getChapters(manga) {
        const { data } = await this._fetchAPI(`manhuas/${encodeURIComponent(manga.id)}`);
        const page = async (number) => {
            const uri = new URL(`chapters/manhua/${data.id}`, API);
            uri.searchParams.set('page', number);
            uri.searchParams.set('perPage', 100);
            uri.searchParams.set('sort', 'desc');
            return this._fetchAPI(uri);
        };
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.meta.totalPages), page, {
            concurrency: 2,
            perSecond: PACE,
        });
        return [first, ...rest]
            .flatMap((result) => result.data)
            .map((chapter) => {
                const number = String(Number(chapter.chapterNumber));
                const title = (chapter.title || '').trim();
                return {
                    id: `${manga.id}/${number}`,
                    title: 'Capítulo ' + number + (title ? ': ' + title : ''),
                };
            });
    }

    async _getPages(chapter) {
        const [slug, number] = chapter.id.split('/');
        const { data } = await this._fetchAPI(
            `chapters/${encodeURIComponent(slug)}/${encodeURIComponent(number)}`,
        );
        return data.pages.map((page) => new URL(page.imageUrl, API_ROOT).href);
    }

    _fetchAPI(endpoint) {
        return this.fetchJSON(new Request(new URL(endpoint, API), this.requestOptions));
    }
}

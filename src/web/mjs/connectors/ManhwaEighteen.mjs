import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * Manhwa18.net, as the Manhwa18.net extension of Keiyoushi reads it (src/all/manhwa18net): every page carries its data
 * as JSON in the `data-page` attribute of `#app` (Inertia). The list is /manga-list?page=<n> (`props.paginate`), a
 * manga /manga/<slug> (`props.manga`, `props.chapters`), a chapter /manga/<slug>/<chapter slug> whose images are in
 * the HTML of `props.chapterContent`.
 */
export default class ManhwaEighteen extends Connector {
    constructor() {
        super();
        super.id = 'manhwa18-int';
        super.label = 'Manhwa 18 (.net)';
        this.tags = ['hentai', 'multi-lingual'];
        this.url = 'https://manhwa18.net';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    // the data of a page of the website (`props` of the Inertia page)
    async _getProps(path) {
        const request = new Request(new URL(path, this.url), this.requestOptions);
        const [app] = await this.fetchDOM(request, '#app[data-page]', 3);
        if (!app) {
            throw new Error(`No data was found on "${request.url}"!`);
        }
        return JSON.parse(app.dataset.page).props || {};
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.split('/').filter(Boolean)[1];
        const { manga } = await this._getProps('/manga/' + slug);
        return new Manga(this, '/manga/' + manga.slug, manga.name.trim());
    }

    async _getMangas() {
        const page = async (number) => {
            const props = await this._getProps('/manga-list?page=' + number);
            return props.paginate || props.mangas || props.popularManga || props.latestManhwaMain;
        };
        const first = await page(1);
        // a paginator that does not tell the last page is followed page after page
        const rest = [];
        if (first.last_page) {
            rest.push(
                ...(await inParallel(pagesFrom(2, first.last_page), page, {
                    concurrency: 3,
                    perSecond: 3,
                })),
            );
        } else {
            for (let number = 2, last = first; last.next_page_url && last.data.length; number++) {
                last = await page(number);
                rest.push(last);
            }
        }
        const seen = new Set();
        return [first, ...rest]
            .flatMap((listing) => listing.data || [])
            .map((manga) => ({ id: '/manga/' + manga.slug, title: manga.name.trim() }))
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const props = await this._getProps(manga.id);
        const slug = props.manga ? props.manga.slug : manga.id.split('/').pop();
        return (props.chapters || []).map((chapter) => ({
            id: `/manga/${slug}/${chapter.slug}`,
            title: chapter.name.trim(),
            language: '',
        }));
    }

    async _getPages(chapter) {
        const { chapterContent } = await this._getProps(chapter.id);
        if (!chapterContent) {
            throw new Error('The content of the chapter was not found!');
        }
        return [...this.createDOM(chapterContent).querySelectorAll('source')]
            .map(
                (image) =>
                    image.getAttribute('src') ||
                    image.getAttribute('data-src') ||
                    image.getAttribute('data-lazy-src'),
            )
            .filter(Boolean)
            .map((link) => this.getAbsolutePath(link, this.url));
    }
}

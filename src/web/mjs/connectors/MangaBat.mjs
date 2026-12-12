import MangaNel from './MangaNel.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

// the cards of a page of the manga list in the older (legacy) layout of the MangaBox websites, which this website keeps
const LEGACY_MANGAS =
    ':is(div.truyen-list > div.list-truyen-item-wrap, div.comic-list > .list-comic-item-wrap):has(a[data-id]) h3 a';

export default class MangaBat extends MangaNel {
    constructor() {
        super();
        super.id = 'mangabat';
        super.label = 'MangaBat';
        this.tags = ['manga', 'webtoon', 'english'];
        this.url = 'https://www.mangabats.com';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [title] = await this.fetchDOM(
            request,
            'div.manga-info-top h1, div.manga-info-top h2, div.panel-story-info h1, div.panel-story-info h2',
        );
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    async _getMangas() {
        const page = async (number) => {
            const uri = new URL('/manga-list/latest-manga', this.url);
            uri.searchParams.set('page', number);
            const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
            const last = body.querySelector(
                'div.group_page a.page_last, div.group-page a.page-last',
            );
            return {
                mangas: [...body.querySelectorAll(LEGACY_MANGAS)].map((element) => ({
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: element.textContent.trim(),
                })),
                last: last
                    ? parseInt(
                          new URL(last.getAttribute('href'), uri).searchParams.get('page'),
                          10,
                      ) || 1
                    : 1,
            };
        };
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.last), page, {
            concurrency: 2,
            perSecond: 2,
            wait: (ms) => this.wait(ms),
        });
        const seen = new Set();
        return [first, ...rest]
            .flatMap((entry) => entry.mangas)
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }
}

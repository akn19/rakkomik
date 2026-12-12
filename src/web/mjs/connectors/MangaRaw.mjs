import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * MangaGeko (www.mgeko.cc), as the MangaGeko extension of Keiyoushi (src/en/mangarawclub) and HaruNeko read it: the
 * list comes from /browse-comics/data/ (JSON with the cards of a page as HTML), the chapters from
 * /manga/<slug>/all-chapters/ and the pages from the reader of a chapter.
 */
export default class MangaRaw extends Connector {
    constructor() {
        super();
        super.id = 'mangaraw';
        super.label = 'MangaGeko';
        this.tags = ['multi-lingual', 'manga', 'webtoon'];
        this.url = 'https://www.mgeko.cc';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(
            request,
            'div.main-head h1[itemprop="name"], .novel-header h1',
        );
        const id = uri.pathname + uri.search;
        const title = data[0].textContent.trim();
        return new Manga(this, id, title);
    }

    async _getMangas() {
        const first = await this._getMangasFromPage(1);
        const rest = await inParallel(
            pagesFrom(2, first.pages),
            (page) => this._getMangasFromPage(page),
            { concurrency: 3, perSecond: 3, wait: (ms) => this.wait(ms) },
        );
        const seen = new Set();
        return [first, ...rest]
            .flatMap((page) => page.mangas)
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    // a page of the list: its cards come as HTML in the JSON, with the number of pages
    async _getMangasFromPage(page) {
        const uri = new URL('/browse-comics/data/', this.url);
        uri.searchParams.set('page', page);
        uri.searchParams.set('safe_mode', '0');
        const data = await this.fetchJSON(new Request(uri, this.requestOptions), 3);
        const cards = [
            ...this.createDOM(data.results_html || '').querySelectorAll('.comic-card__title a'),
        ];
        return {
            pages: data.num_pages || 1,
            mangas: cards.map((element) => ({
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.textContent.trim(),
            })),
        };
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id.replace(/\/?$/, '/all-chapters/'), this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'ul.chapter-list > li a');
        return data.map((element) => {
            const title = element.querySelector('.chapter-title, .chapter-number').textContent;
            const language = title.match(/-([a-z]+)-li/);
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: title.replace(/-([a-z]+)-li/, ' ($1)').trim(),
                language: language ? language.pop() : 'raw',
            };
        });
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(
            request,
            '#chapter-reader source, section.page-in div source[onerror]',
        );
        return data
            .map((element) => this.getAbsolutePath(element.getAttribute('src'), request.url))
            .filter((link) => !link.includes('credits-mgeko'));
    }
}

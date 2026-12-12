import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Manga Online (mangaonline.love, Brazilian Portuguese), as the Manga Online extension of Keiyoushi reads it
 * (src/pt/mangaonline): a WordPress site whose catalog is /manga/ (then /manga/page/<n>/), a manga is
 * /manga/<slug>/ with its chapters, a chapter is /capitulo/<slug>/ with its images.
 */
export default class MangaOnline extends Connector {
    constructor() {
        super();
        super.id = 'mangaonline';
        super.label = 'MangaOnline';
        this.tags = ['manga', 'webtoon', 'portuguese'];
        this.url = 'https://mangaonline.love';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangaFromURI(uri) {
        let path = uri.pathname;
        // a chapter links to its manga
        if (path.startsWith('/capitulo/')) {
            const [link] = await this.fetchDOM(
                new Request(new URL(path, this.url), this.requestOptions),
                'a.reader-title__manga',
            );
            path = new URL(link.getAttribute('href'), this.url).pathname;
        }
        const [title] = await this.fetchDOM(
            new Request(new URL(path, this.url), this.requestOptions),
            'h1.manga-title',
        );
        return new Manga(this, path, this._ownText(title) || title.textContent.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const uri = new URL(page > 1 ? `/manga/page/${page}/` : '/manga/', this.url);
            uri.searchParams.set('ordem', 'recentes');
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions), undefined, 3);
            const mangas = [...dom.querySelectorAll('article.home-manga-card, .manga-card')].map(
                (card) => ({
                    id: this.getRootRelativeOrAbsoluteLink(
                        card.querySelector('a[href*="/manga/"]'),
                        this.url,
                    ),
                    title: card.querySelector('h3').textContent.trim(),
                }),
            );
            mangaList.push(...mangas);
            run = mangas.length > 0 && dom.querySelector('a.next.page-numbers') !== null;
            // the pages are built on each request: three a second at most (as Keiyoushi does)
            await this.wait(350);
        }
        const seen = new Set();
        return mangaList.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, '.chapters-list li.chapter-item a.chapter-link');
        return data.map((element) => ({
            id: this.getRootRelativeOrAbsoluteLink(element, this.url),
            title: element.textContent.trim(),
        }));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'source.chapter-image');
        return data.map((element) =>
            this.getAbsolutePath(element.getAttribute('src'), request.url),
        );
    }

    // the text of the element itself, without the one of its children (Jsoup: ownText)
    _ownText(element) {
        return [...element.childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent)
            .join('')
            .trim();
    }
}

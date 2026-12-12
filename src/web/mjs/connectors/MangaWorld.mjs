import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// Manga World, as the Mangaworld extension of Keiyoushi reads it (the theme MangaWorld)
export default class MangaWorld extends Connector {
    constructor() {
        super();
        super.id = 'mangaworld';
        super.label = 'Manga World';
        this.tags = ['manga', 'webtoon', 'italian'];
        this.url = 'https://www.mangaworld.me';
    }

    /*
     * Instead of the content, the website may answer a script that sets a cookie (document.cookie="MWCookie=...") and
     * loads the page again: the cookie is sent from then on (also with the images), and the page is asked again.
     */
    async _fetchPage(uri) {
        let request = new Request(uri, this.requestOptions);
        let dom = await this.fetchDOM(request);
        let script = [...dom.querySelectorAll('script')]
            .map((element) => element.textContent)
            .join('\n');
        let match = script.match(/document\.cookie\s*=\s*["'](MWCookie[^"']+)/);
        if (!match || dom.querySelector('.manga-info, .archive-grid, article.card, .reader-page')) {
            return dom;
        }
        let cookie = match[1].split(';')[0].trim();
        let others = (this.requestOptions.headers.get('x-cookie') || '')
            .split(';')
            .map((part) => part.trim())
            .filter((part) => part && !part.startsWith('MWCookie='));
        this.requestOptions.headers.set('x-cookie', [...others, cookie].join('; '));
        return this.fetchDOM(new Request(uri, this.requestOptions));
    }

    // the address of a manga is /manga/<id>/<slug>, anything after it belongs to a chapter
    async _getMangaFromURI(uri) {
        let segments = uri.pathname.split('/').filter(Boolean).slice(0, 3);
        let id = '/' + segments.join('/');
        let dom = await this._fetchPage(new URL(id, this.url));
        let title = dom.querySelector('.manga-info h1.manga-title');
        return new Manga(this, id, title.textContent.trim());
    }

    async _getMangas() {
        let mangaList = [];
        for (let page = 1, run = true; run; page++) {
            let mangas = await this._getMangasFromPage(page);
            mangaList.push(...mangas.list);
            run = mangas.list.length > 0 && mangas.next;
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        let uri = new URL('/archive', this.url);
        uri.searchParams.set('page', page);
        let dom = await this._fetchPage(uri);
        let list = [...dom.querySelectorAll('.archive-grid .archive-card, article.card')]
            .map((card) => card.querySelector('.card-title a'))
            .filter(Boolean)
            .map((link) => {
                return {
                    id: this.getRootRelativeOrAbsoluteLink(link, this.url).replace(/\/$/, ''),
                    title: (link.getAttribute('title') || link.textContent).trim(),
                };
            });
        return { list, next: !!dom.querySelector('.pager a[rel="next"]') };
    }

    async _getChapters(manga) {
        let dom = await this._fetchPage(new URL(manga.id, this.url));
        let rows = [...dom.querySelectorAll('.volume-list .ch-row, ul.ch-list li.ch-row')];
        return rows
            .map((row) => row.querySelector('a.ch'))
            .filter(Boolean)
            .map((link) => {
                let name = link.closest('.ch-row').querySelector('.ch-name') || link;
                return {
                    id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                    title: name.textContent.trim(),
                };
            });
    }

    // the reader shows all pages of the chapter in its list view
    async _getPages(chapter) {
        let uri = new URL(chapter.id, this.url);
        uri.searchParams.set('style', 'list');
        let dom = await this._fetchPage(uri);
        return [...dom.querySelectorAll('source.reader-page')].map((image) =>
            this.getAbsolutePath(image.getAttribute('src'), uri.href),
        );
    }
}

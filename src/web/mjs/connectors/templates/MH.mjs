import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../../engine/Parallel.mjs';

/*
 * MH: the theme of a family of Chinese websites (Kuimh, 78te, ...), as the template MH of HaruNeko reads it: the list from
 * the pages of /booklist, the chapters from the page of a manga (the newest first), the images from
 * the page of a chapter (lazy loaded from data-src, data-original or data-echo).
 */
export default class MH extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = [];
        this.url = undefined;

        this.path = '/booklist?page=%PAGE%';
        this.pathMatch = /page=(\d+)/;
        this.queryMangasPageCount = 'div.page-pagination div.pagination li:nth-last-child(2) a';
        this.queryMangas = 'ul.mh-list li div.mh-item-detali h2.title a';
        this.queryMangaTitle = 'section.banner_detail div.info h1';
        this.queryChapter = [
            'div#chapterlistload ul#detail-list-select li a',
            'div#chapterlistload ul#detail-list-select-1 li a',
        ].join(', ');
        this.queryPages = 'div.comiclist div.comicpage source';
    }

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, this.queryMangaTitle);
        let id = uri.pathname + uri.search;
        let title = data[0].textContent.trim();
        return new Manga(this, id, title);
    }

    async _getMangas() {
        const first = await this._getMangasPage(1);
        // the pagination names the last page; without it the pages are asked for until an empty one
        const [last] = first.dom.querySelectorAll(this.queryMangasPageCount);
        const match = last && last.href.match(this.pathMatch);
        if (match) {
            const pages = await inParallel(
                pagesFrom(2, parseInt(match[1])),
                (page) => this._getMangasFromPage(page),
                { concurrency: 3, perSecond: 3, wait: this.wait.bind(this) },
            );
            return [first.mangas, ...pages].flat();
        }
        const mangaList = [...first.mangas];
        for (let page = 2, run = first.mangas.length > 0; run; page++) {
            const mangas = await this._getMangasFromPage(page);
            // a website that shows its last page again for any later one ends the list as well
            run = mangas.length > 0 && !mangaList.some((manga) => manga.id === mangas[0].id);
            if (run) {
                mangaList.push(...mangas);
            }
        }
        return mangaList;
    }

    async _getMangasPage(page) {
        const uri = new URL(this.path.replace('%PAGE%', page), this.url);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions), undefined, 3);
        return { dom, mangas: this._mangasOf(dom, uri) };
    }

    async _getMangasFromPage(page) {
        return (await this._getMangasPage(page)).mangas;
    }

    _mangasOf(dom, uri) {
        return [...dom.querySelectorAll(this.queryMangas)].map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, uri.href),
                title: element.textContent.trim(),
            };
        });
    }

    async _getChapters(manga) {
        let request = new Request(new URL(manga.id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, this.queryChapter);
        // the website names the first chapter first
        return data.reverse().map((element) => {
            const text = element.childNodes[0] && element.childNodes[0].nodeValue;
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: (text || element.textContent).trim(),
            };
        });
    }

    async _getPages(chapter) {
        let request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, this.queryPages);
        return data.map((element) =>
            this.getAbsolutePath(
                element.dataset.src ||
                    element.dataset.original ||
                    element.dataset.echo ||
                    element.getAttribute('src'),
                request.url,
            ),
        );
    }
}

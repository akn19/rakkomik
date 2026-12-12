import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// Manman Comic, as HaruNeko reads it (ManmanApp.ts); Keiyoushi has no extension for it.
export default class ManmanApp extends Connector {
    constructor() {
        super();
        super.id = 'manmanapp';
        super.label = 'Manman Comic 漫漫漫画';
        this.tags = ['manga', 'webtoon', 'chinese'];
        this.url = 'https://www.manmanapp.com';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [title] = await this.fetchDOM(request, 'div.cartoon li.title');
        title.querySelectorAll('span').forEach((element) => element.remove());
        return new Manga(this, uri.pathname + uri.search, title.textContent.trim());
    }

    async _getMangas() {
        const mangaList = [];
        const seen = new Set();
        for (let page = 1, run = true; run; page++) {
            const mangas = (await this._getMangasFromPage(page)).filter(
                (manga) => !seen.has(manga.id) && seen.add(manga.id),
            );
            // a page after the last one is empty, or repeats the last one
            mangaList.push(...mangas);
            run = mangas.length > 0;
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        const request = new Request(
            new URL(`/comic/category_${page}.html`, this.url),
            this.requestOptions,
        );
        const data = await this.fetchDOM(request, 'div.classification li.title a');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.text.trim(),
            };
        });
    }

    /*
     * The API of the chapters stops after a few pages: reading them from the first chapter on and from the last one
     * back gets the most of them (HaruNeko).
     */
    async _getChapters(manga) {
        const id = manga.id.match(/(\d+)\.html/)[1];
        const chapters = new Map();
        for (const sort of ['0', '1']) {
            for (let page = 1, run = true; run; page++) {
                const known = chapters.size;
                const list = await this._getChaptersFromPage(id, sort, page);
                list.forEach((chapter) => chapters.set(chapter.id, chapter));
                // stop at an empty page, and at a page that brings nothing new
                run = chapters.size > known;
            }
        }
        const number = (chapter) => parseInt(chapter.id.match(/(\d+)\.html/)[1]);
        return [...chapters.values()].sort((self, other) => number(other) - number(self));
    }

    async _getChaptersFromPage(id, sort, page) {
        const request = new Request(new URL('/works/comic-list-ajax.html', this.url), {
            ...this.requestOptions,
            method: 'POST',
            body: new URLSearchParams({ id, sort, page }).toString(),
            headers: {
                'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'x-requested-with': 'XMLHttpRequest',
            },
        });
        const data = await this.fetchJSON(request);
        return data.code == 1
            ? data.data.map((element) => {
                  return {
                      id: '/comic/detail-' + element.id + '.html',
                      title: element.title.trim(),
                  };
              })
            : [];
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'source.man_img');
        return data.map((ele) => this.getAbsolutePath(ele, request.url));
    }
}

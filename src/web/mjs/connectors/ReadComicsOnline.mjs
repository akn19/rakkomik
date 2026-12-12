import MangaReaderCMS from './templates/MangaReaderCMS.mjs';
import Manga from '../engine/Manga.mjs';

// The website left the layout of the theme (read as Keiyoushi and HaruNeko read it today)
export default class ReadComicsOnline extends MangaReaderCMS {
    constructor() {
        super();
        super.id = 'readcomicsonline';
        super.label = 'ReadComicsOnline.ru';
        this.tags = ['comic', 'english'];
        this.url = 'https://readcomicsonline.ru';
        this.links = {
            login: 'https://readcomicsonline.ru/auth/login',
        };

        this.queryChapters = '.overflow-hidden.border-ink-600 > a';
        this.queryPages = 'div#reader-all source';
        this.queryTitleForURI = 'h1.text-2xl';
        this.language = 'en';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, this.queryTitleForURI);
        return new Manga(this, uri.pathname, data[0].textContent.trim());
    }

    async _getMangas() {
        // the text view of the list names every comic on one page
        const request = new Request(
            new URL('/comic-list?view=text', this.url),
            this.requestOptions,
        );
        const data = await this.fetchDOM(request, 'div.comic-list-layout div.grid a');
        const mangas = data
            .map((anchor) => ({
                id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                title: anchor.textContent.trim(),
            }))
            .filter((manga) => manga.id.startsWith('/comic/') && manga.title);
        // otherwise the list of cards, page by page
        return mangas.length > 0
            ? mangas
            : this._getMangasFromPages(
                  (page) => new URL(`/comic-list?sort=views&page=${page}`, this.url),
                  'div.comic-list-layout .grid > .group a.block.text-sm.font-semibold',
                  (anchor) => ({
                      id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                      title: anchor.textContent.trim(),
                  }),
                  'nav a[rel="next"]',
                  'nav a[href*="page="]',
              );
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, this.queryChapters);
        const seen = new Set();
        return data
            .map((anchor) => {
                const name = (anchor.querySelector('.text-brand-400') || anchor).textContent.trim();
                return {
                    id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                    title: name.replace(manga.title, '').trim() || name,
                    language: this.language,
                };
            })
            .filter((chapter) => !seen.has(chapter.id) && seen.add(chapter.id));
    }
}

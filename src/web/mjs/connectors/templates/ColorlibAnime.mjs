import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';

/*
 * The theme ColorlibAnime (SekteKomik), as the colorlibanime multisrc of Keiyoushi reads it (lib-multisrc/colorlibanime of
 * keiyoushi/extensions-source, 2026-12): the mangas from the pages of /manga (A-Z), the chapters from the episodes of the
 * page of a manga, the pages from the images of the reader. The images of a page are `source` elements for a connector
 * (see Connector.createDOM), so the selectors name `source` where the website has `img`.
 */

const LIST_ENTRIES = '.product__page__content > [style]:has(.col-6) .product__item';
const LIST_NEXT = '.fa-angle-right';
// a website that would never end its list must not keep the connector busy for ever
const MAX_PAGES = 1000;

export default class ColorlibAnime extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = [];
        this.url = undefined;
    }

    async _getMangaFromURI(uri) {
        const request = new Request(new URL(uri.pathname, this.url), this.requestOptions);
        const [title] = await this.fetchDOM(request, '.anime__details__content h3');
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    async _getListPage(number) {
        const uri = new URL('/manga', this.url);
        uri.searchParams.set('page', number);
        uri.searchParams.set('sort', 'default');
        uri.searchParams.set('search', '');
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        const mangas = body
            ? [...body.querySelectorAll(LIST_ENTRIES)]
                  .map((entry) => {
                      const link = entry.querySelector('a.img-link');
                      const title = entry.querySelector('h5');
                      return link && title
                          ? {
                                id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                                title: title.textContent.trim(),
                            }
                          : null;
                  })
                  .filter(Boolean)
            : [];
        return { mangas, next: Boolean(body && body.querySelector(LIST_NEXT)) };
    }

    async _getMangas() {
        const mangas = [];
        for (let number = 1; number <= MAX_PAGES; number++) {
            const page = await this._getListPage(number);
            mangas.push(...page.mangas);
            if (!page.next || page.mangas.length === 0) {
                break;
            }
        }
        const seen = new Set();
        return mangas.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const links = await this.fetchDOM(request, '.anime__details__episodes a');
        return links.map((link) => ({
            id: this.getRootRelativeOrAbsoluteLink(link, this.url),
            title: link.textContent.replace(/\s+/g, ' ').trim(),
        }));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const images = await this.fetchDOM(request, '.container .read-img > source');
        return images
            .map((image) => image.getAttribute('src'))
            .filter(Boolean)
            .map((link) => this.getAbsolutePath(link, request.url));
    }
}

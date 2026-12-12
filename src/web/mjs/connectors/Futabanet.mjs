import SpeedBinb from './templates/SpeedBinb.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * がうがうモンスター＋ (Futabanet Monster): the list of works and their episodes as the extension of Keiyoushi
 * (ja/gaugaumonsterplus) reads them; an episode page is the SpeedBinb reader itself.
 */
export default class Futabanet extends SpeedBinb {
    constructor() {
        super();
        super.id = 'futabanet';
        super.label = 'がうがうモンスター (Futabanet Monster)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://gaugau.futabanet.jp';
    }

    async _getMangaFromURI(uri) {
        // the page of a work (/list/work/<id>) or of its episodes
        const match = uri.pathname.match(/^\/list\/work\/[^/]+/);
        const id = match ? match[0] : uri.pathname;
        const request = new Request(new URL(id + '/episodes', this.url), this.requestOptions);
        const data = await this.fetchDOM(request, '.mbOff h1');
        return new Manga(this, id, data[0].textContent.trim());
    }

    async _getMangas() {
        const mangas = [];
        for (let page = 1, run = true; run; page++) {
            const uri = new URL('/list/works', this.url);
            uri.searchParams.set('page', page);
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            const links = [...dom.querySelectorAll('.works__grid .list__box h4 a')];
            mangas.push(
                ...links.map((element) => ({
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: element.textContent.trim(),
                })),
            );
            run =
                links.length > 0 &&
                dom.querySelector('ol.pagination li.next a:not([href="#"])') !== null;
        }
        return mangas;
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id + '/episodes', this.url), this.requestOptions);
        // the episodes that are only in the app, or only in the complete edition, are left out
        const data = await this.fetchDOM(
            request,
            '#episodes .episode__grid:not(:has(.episode__button-app, .episode__button-complete)) a',
        );
        return data.map((element) => {
            const number = element.querySelector('.episode__num');
            const title = element.querySelector('.episode__title');
            const epnum = number ? number.textContent.trim() : '';
            const name = title ? title.textContent.trim() : '';
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: name ? [epnum, name].join(' - ') : epnum,
            };
        });
    }

    async _getPages(chapter) {
        return this._getPagesFromReader(new URL(chapter.id, this.url));
    }
}

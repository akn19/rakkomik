import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// HeavenManga, as the HeavenManga extension of Keiyoushi reads it
export default class HeavenManga2 extends Connector {
    constructor() {
        super();
        super.id = 'heavenmanga2';
        super.label = 'HeavenManga';
        this.tags = ['manga', 'spanish'];
        this.url = 'https://heavenmanga.com';
    }

    async _initializeConnector() {
        let uri = new URL(this.url);
        let request = new Request(uri.href, this.requestOptions);
        // website sometimes loads infinity (because of broken image links) => always resolve
        return Engine.Request.fetchUI(request, '').catch(() => Promise.resolve());
    }

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, 'div.site-content div.post-title h3');
        let id = uri.pathname;
        let title = data[0].textContent.trim();
        return new Manga(this, id, title);
    }

    async _getMangas() {
        let mangaList = [];
        for (let page = 1, run = true; run; page++) {
            let uri = new URL('/top', this.url);
            uri.searchParams.set('orderby', 'views');
            uri.searchParams.set('pages', page);
            let dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            let mangas = [...dom.querySelectorAll('div.page-item-detail')]
                .filter((element) => element.querySelector('a'))
                .map((element) => {
                    let link = element.querySelector('a');
                    let name = element.querySelector('div.manga-name') || link;
                    return {
                        id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                        title: name.textContent.trim(),
                    };
                });
            mangaList.push(...mangas);
            run = mangas.length > 0 && !!dom.querySelector('ul.pagination a[rel="next"]');
        }
        return mangaList;
    }

    // the manga page answers the list of its chapters as JSON to the request of its data table
    async _getChapters(manga) {
        let uri = new URL(manga.id, this.url);
        uri.searchParams.set('columns[0][data]', 'number');
        uri.searchParams.set('columns[0][orderable]', 'true');
        uri.searchParams.set('columns[1][data]', 'created_at');
        uri.searchParams.set('columns[1][searchable]', 'true');
        uri.searchParams.set('order[0][column]', '1');
        uri.searchParams.set('order[0][dir]', 'desc');
        uri.searchParams.set('start', '0');
        uri.searchParams.set('length', '10000');
        let request = new Request(uri, this.requestOptions);
        request.headers.set('X-Requested-With', 'XMLHttpRequest');
        let { data } = await this.fetchJSON(request);
        let base = manga.id.replace(/\/+$/, '');
        // the order of the website is a mess, the number at the start of the slug is the one of the chapter
        let number = (slug) => parseFloat((String(slug).match(/^\d+(?:\.\d+)?/) || ['0'])[0]);
        return data
            .slice()
            .sort((self, other) => number(other.slug) - number(self.slug))
            .map((chapter) => {
                return {
                    // the address of the chapter, with the identifier of its reader after the hash
                    id: `${base}/${chapter.slug}#${chapter.id}`,
                    title: 'Capítulo ' + chapter.slug,
                    language: '',
                };
            });
    }

    async _getPages(chapter) {
        let reader = chapter.id.split('#')[1];
        if (!reader) {
            throw new Error(
                'The chapter has no identifier of its reader, update the list of chapters!',
            );
        }
        let request = new Request(new URL('/manga/ver/' + reader, this.url), this.requestOptions);
        let scripts = await this.fetchDOM(request, 'script');
        let script = scripts
            .map((element) => element.textContent)
            .find((text) => /pUrl/.test(text));
        let match = (script || '').match(/pUrl\s*=\s*(\[[\s\S]*?\])\s*;/);
        if (!match) {
            throw new Error('The list of pages was not found!');
        }
        // the list is a script literal that may end its entries with a comma
        let pages = JSON.parse(match[1].replace(/,\s*(\}|\])/g, '$1'));
        return pages.map((page) => this.getAbsolutePath(page.imgURL.trim(), request.url));
    }
}

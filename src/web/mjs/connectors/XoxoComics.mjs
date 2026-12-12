import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class XoxoComics extends Connector {
    constructor() {
        super();
        super.id = 'xoxocomics';
        super.label = 'XoxoComics';
        this.tags = ['comic', 'english'];
        this.url = 'https://xoxocomic.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangaFromURI(uri) {
        // a link to a chapter names the comic in its first two segments: /comic/<slug>/<chapter>
        const id = uri.pathname.split('/').slice(0, 3).join('/');
        const request = new Request(new URL(id, this.url), this.requestOptions);
        const [title] = await this.fetchDOM(request, '#item-detail > h1.title-detail');
        return new Manga(this, id, title.textContent.replace(/ Comic/i, '').trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (const letter of '0abcdefghijklmnopqrstuvwxyz'.split('')) {
            for (let page = 1, run = true; run; page++) {
                const mangas = await this._getMangasFromPage(page, letter);
                mangaList.push(...mangas);
                run = mangas.length > 0;
            }
        }
        // a comic may be listed under more than one letter
        return mangaList.filter(
            (manga, index) => mangaList.findIndex((other) => other.id === manga.id) === index,
        );
    }

    async _getMangasFromPage(page, letter) {
        const uri = new URL(`/comic-list?c=${letter}&page=${page}`, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.chapter a');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.textContent.trim(),
            };
        });
    }

    async _getChapters(manga) {
        const chapterList = [];
        let uri = new URL(manga.id, this.url);
        // the list of chapters is split into pages, each links to the next one
        for (const seen = new Set(); uri && !seen.has(uri.href);) {
            seen.add(uri.href);
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            for (const row of dom.querySelectorAll('div.list-chapter li.row:not(.heading)')) {
                const link = row.querySelector('a');
                if (link) {
                    chapterList.push({
                        id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                        title:
                            link.textContent.replace(manga.title, '').trim() ||
                            link.textContent.trim(),
                        language: '',
                    });
                }
            }
            const next = dom.querySelector('ul.pagination a[rel="next"]');
            uri = next ? new URL(this.getAbsolutePath(next, uri.href)) : undefined;
        }
        return chapterList;
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id + '/all', this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(
            request,
            'div.page-chapter > source, li.blocks-gallery-item source',
        );
        // some images have an empty attribute that is no image
        const valid = (link) => /^https?:\/\//i.test(link || '');
        const pages = data
            .map((element) =>
                ['data-original', 'data-src', 'src']
                    .map((attribute) => {
                        const value = element.getAttribute(attribute);
                        return value && value.trim()
                            ? this.getAbsolutePath(value.trim(), request.url)
                            : '';
                    })
                    .find(valid),
            )
            .filter(Boolean);
        // the image server answers with status 404 even when it sends the image: the connector reads it regardless
        return [...new Set(pages)].map((link) => this.createConnectorURI(link));
    }
}

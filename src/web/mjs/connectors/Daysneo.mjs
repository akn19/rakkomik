import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * daysneo, as the extension of Keiyoushi reads it (src/ja/daysneo of keiyoushi/extensions-source, 2026-12): the pages
 * for phones (/sp/...), the list from the ranking of all works, the chapters from the table of contents ("もくじ") of a
 * work, the images from the scripts of the page-by-page reader or else from the vertical reader.
 */
export default class Daysneo extends Connector {
    constructor() {
        super();
        super.id = 'daysneo';
        super.label = 'daysneo';
        this.tags = ['manga', 'japanese', 'hentai'];
        this.url = 'https://daysneo.com';
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:www\.)?daysneo\.com$/.test(uri.origin);
    }

    // the page for phones of a work or an episode: /works/<id>.html -> /sp/works/<id>.html
    _phoneURL(path) {
        return new URL('/sp' + path.replace(/^\/sp\//, '/'), this.url);
    }

    async _getMangaFromURI(uri) {
        const work = uri.pathname.match(/\/works\/([0-9a-f]{32})/);
        if (!work) {
            throw new Error(`The address "${uri.href}" is no work of ${this.label}!`);
        }
        const id = `/works/${work[1]}.html`;
        const request = new Request(this._phoneURL(id), this.requestOptions);
        const [title] = await this.fetchDOM(request, 'div.inner.top p.f150, p.f150');
        return new Manga(this, id, title.textContent.trim());
    }

    async _getMangas() {
        const mangas = [];
        const seen = new Set();
        for (let page = 1, next = true; next; page++) {
            const uri = new URL('/sp/ranking/all/', this.url);
            uri.searchParams.set('page_num', page);
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            const fresh = [...dom.querySelectorAll('ul.tile > li strong a[href*="/works/"]')]
                .map((link) => {
                    const work = link.getAttribute('href').match(/\/works\/([0-9a-f]{32})/);
                    return work && { id: `/works/${work[1]}.html`, title: link.textContent.trim() };
                })
                .filter((manga) => manga && !seen.has(manga.id) && seen.add(manga.id));
            mangas.push(...fresh);
            next = fresh.length > 0 && !!dom.querySelector('li.last a');
        }
        return mangas;
    }

    async _getChapters(manga) {
        const request = new Request(this._phoneURL(manga.id), this.requestOptions);
        const dom = await this.fetchDOM(request);
        const heading = [...dom.querySelectorAll('h3')].find((element) =>
            element.textContent.includes('もくじ'),
        );
        const contents = heading && heading.nextElementSibling;
        if (!contents) {
            return [];
        }
        // episodes without a link are only shown to editors; the oldest comes first
        return [...contents.querySelectorAll('li strong a[href*="/episode/"]')]
            .map((link) => {
                const episode = link
                    .getAttribute('href')
                    .match(/\/works\/([0-9a-f]{32})\/episode\/([0-9a-f]{32})/);
                return (
                    episode && {
                        id: `/works/${episode[1]}/episode/${episode[2]}.html`,
                        title: link.textContent.trim(),
                    }
                );
            })
            .filter(Boolean)
            .reverse();
    }

    async _getPages(chapter) {
        const request = new Request(this._phoneURL(chapter.id), this.requestOptions);
        const response = await fetch(request);
        const html = await response.text();
        // the page-by-page reader sets each page from a script, the vertical one has the images in place
        const slides = new Map();
        for (const match of html.matchAll(/#page_' \+ (\d+)\)\.attr\("src", "([^"]+)"\)/g)) {
            if (!slides.has(match[1])) {
                slides.set(match[1], match[2]);
            }
        }
        const images = slides.size
            ? [...slides.entries()].sort((a, b) => a[0] - b[0]).map((entry) => entry[1])
            : [...this.createDOM(html).querySelectorAll('source.lazy[src*="/work/p_"]')].map(
                  (image) => image.getAttribute('src'),
              );
        return images.map((image) => this.getAbsolutePath(image, request.url));
    }
}

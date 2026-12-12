import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * LELSCAN-VF runs the FuzzyDoodle theme (as the extension of Keiyoushi reads it): lists and chapters come in pages until
 * the pagination has no next page, and the images of a chapter keep their address in one of several attributes.
 */
export default class LELScanVF extends Connector {
    constructor() {
        super();
        super.id = 'lelscanvf';
        super.label = 'LELSCAN-VF';
        this.tags = ['manga', 'french'];
        this.url = 'https://www.lelscanfr.com';
        this.queryNextPage = 'ul.pagination > li:last-child:not(.pagination-disabled)';
    }

    // links without www name the same website
    canHandleURI(uri) {
        return /^(www\.)?lelscanfr\.com$/.test(uri.hostname);
    }

    async _getMangaFromURI(uri) {
        const request = new Request(new URL(uri.pathname, this.url), this.requestOptions);
        const [data] = await this.fetchDOM(
            request,
            'main > section > div div.flex > h1, main > section > div div.flex > h2, section source.object-cover',
        );
        const title = data.tagName === 'SOURCE' ? data.getAttribute('alt') : this.ownText(data);
        return new Manga(this, uri.pathname, title.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const uri = new URL(`/manga?page=${page}`, this.url);
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            const mangas = [...dom.querySelectorAll('div#card-real')]
                .map((card) => {
                    const link = card.querySelector('a[href]');
                    const title =
                        card.querySelector('h2.text-sm') || card.querySelector('source[alt]');
                    return link && title
                        ? {
                              id: new URL(link.getAttribute('href'), uri).pathname,
                              title: (title.getAttribute('alt') || title.textContent).trim(),
                          }
                        : undefined;
                })
                .filter(Boolean);
            mangaList.push(...mangas);
            run = mangas.length > 0 && !!dom.querySelector(this.queryNextPage);
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const chapterList = [];
        for (let page = 1, run = true; run; page++) {
            const uri = new URL(`${manga.id}?page=${page}`, this.url);
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            const chapters = [...dom.querySelectorAll('div#chapters-list > a[href]')].map(
                (element) => {
                    const name = element.querySelector('#item-title, span');
                    return {
                        id: new URL(element.getAttribute('href'), uri).pathname,
                        title: (name ? this.ownText(name) : element.textContent).trim(),
                    };
                },
            );
            chapterList.push(...chapters);
            run = chapters.length > 0 && !!dom.querySelector(this.queryNextPage);
        }
        return chapterList;
    }

    // the text of the element without the one of its children (a date, a badge), or all of it when it has none
    ownText(element) {
        const text = [...element.childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent)
            .join('');
        return text.trim() ? text : element.textContent;
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const data = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            'div#chapter-container > source',
        );
        return data
            .map((image) => {
                const srcset = image.getAttribute('srcset');
                const link = srcset
                    ? srcset.split(' ')[0]
                    : image.getAttribute('data-cfsrc') ||
                      image.getAttribute('data-src') ||
                      image.getAttribute('data-lazy-src') ||
                      image.getAttribute('src');
                return link ? new URL(link.trim(), uri).href : undefined;
            })
            .filter(Boolean);
    }
}

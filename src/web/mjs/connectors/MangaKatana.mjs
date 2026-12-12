import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

export default class MangaKatana extends Connector {
    constructor() {
        super();
        super.id = 'mangakatana';
        super.label = 'MangaKatana';
        this.tags = ['manga', 'english'];
        this.url = 'https://mangakatana.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');
        this.config = {
            throttle: {
                label: 'Manga list Throttle [ms]',
                description:
                    'Enter the timespan in [ms] to delay consecutive requests to the website for Manga list fetching',
                input: 'numeric',
                min: 100,
                max: 10000,
                value: 400,
            },
        };
    }

    async _getMangaFromURI(uri) {
        // a link into a chapter (/manga/<slug>/c12) belongs to the manga /manga/<slug>
        const [, root, slug] = uri.pathname.split('/');
        const id = root === 'manga' && slug ? '/manga/' + slug : uri.pathname;
        const [body] = await this.fetchDOM(
            new Request(new URL(id, this.url), this.requestOptions),
            'body',
        );
        const heading = body.querySelector('h1.heading');
        const meta = body.querySelector('meta[property="og:title"]');
        return new Manga(this, id, (heading ? heading.textContent : meta.content).trim());
    }

    async _getMangas() {
        // the pagination names the pages up to the last one; when it names only the next few, they are followed
        const pages = [await this._getMangasFromPage(1)];
        for (;;) {
            const known = Math.max(...pages.map((entry) => entry.last));
            const tail = pages[pages.length - 1];
            if (known > pages.length) {
                pages.push(
                    ...(await inParallel(
                        pagesFrom(pages.length + 1, known),
                        (page) => this._getMangasFromPage(page),
                        {
                            concurrency: 3,
                            perSecond: 1000 / Math.max(this.config.throttle.value, 100),
                            wait: (ms) => this.wait(ms),
                        },
                    )),
                );
            } else if (tail.next && tail.mangas.length) {
                pages.push(await this._getMangasFromPage(pages.length + 1));
            } else {
                break;
            }
        }
        const seen = new Set();
        return pages
            .flatMap((entry) => entry.mangas)
            .filter((manga) => manga.title && !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getMangasFromPage(page) {
        const uri = new URL('/manga/page/' + page, this.url);
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        const mangas = [...body.querySelectorAll('div#book_list > div.item div.text > h3 > a')].map(
            (element) => ({
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: this._ownText(element),
            }),
        );
        // the pagination links to the last page of the directory
        const numbers = [...body.querySelectorAll('a.page-numbers')]
            .map((element) =>
                parseInt(
                    ((element.getAttribute('href') || '').match(/\/page\/(\d+)/) || [])[1],
                    10,
                ),
            )
            .filter(Number.isFinite);
        return {
            mangas,
            last: Math.max(page, ...numbers),
            next: Boolean(body.querySelector('a.next.page-numbers')),
        };
    }

    // the text of the element without the text of its children (badges next to the title)
    _ownText(element) {
        const text = [...element.childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent)
            .join('')
            .trim();
        return text || element.textContent.trim();
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const rows = await this.fetchDOM(new Request(uri, this.requestOptions), 'tr:has(.chapter)');
        return rows
            .map((row) => row.querySelector('a'))
            .filter((element) => element)
            .map((element) => ({
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.textContent.trim(),
            }));
    }

    async _getPages(chapter) {
        // the reader script names the variable that holds the images (data-src', <name>) and declares it as var <name>=[...]
        const uri = new URL(chapter.id, this.url);
        const scripts = await this.fetchDOM(new Request(uri, this.requestOptions), 'script');
        const script = scripts
            .map((element) => element.textContent)
            .find((text) => text.includes('data-src'));
        const name = script && (script.match(/data-src['"],\s*(\w+)/) || [])[1];
        const array = name && (script.match(new RegExp('var ' + name + '=\\[([^\\[]*)]')) || [])[1];
        if (!array) {
            throw new Error('The images of this chapter could not be found!');
        }
        return [...array.matchAll(/'([^']*)'/g)].map((match) => this.createConnectorURI(match[1]));
    }
}

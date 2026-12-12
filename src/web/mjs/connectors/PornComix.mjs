import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

export default class PornComix extends Connector {
    constructor() {
        super();
        super.id = 'porncomix';
        super.label = 'PornComix';
        this.tags = ['hentai', 'english'];
        this.url = 'https://bestporncomix.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');
        // Private members for internal use that can be configured by the user through settings menu (set to undefined or false to hide from settings menu!)
        this.config = {
            throttle: {
                label: 'Throttle Requests [ms]',
                description:
                    'Enter the timespan in [ms] to delay consecuitive HTTP requests.\nThe website may ban your IP for to many consecutive requests.',
                input: 'numeric',
                min: 250,
                max: 5000,
                value: 500,
            },
        };
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'h1.post-title, h1.entry-title', 3);
        return new Manga(this, uri.pathname, data[0].textContent.trim());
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
                            concurrency: 2,
                            perSecond: 1000 / Math.max(this.config.throttle.value, 250),
                            wait: (ms) => this.wait(ms),
                        },
                    )),
                );
            } else if (tail.next && tail.mangas.length) {
                await this.wait(this.config.throttle.value);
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
        // the directory of all galleries, newest first
        const uri = new URL(page > 1 ? `/allmultking/page/${page}/` : '/allmultking/', this.url);
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body', 5);
        const mangas = [...body.querySelectorAll('#loops-wrapper article h2.post-title a')].map(
            (element) => ({
                id: this.getRootRelativeOrAbsoluteLink(element, uri.href),
                title: element.textContent.trim(),
            }),
        );
        const numbers = [...body.querySelectorAll('a[href*="/allmultking/page/"]')]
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
            next: Boolean(body.querySelector('a.nextp')),
        };
    }

    async _getChapters(manga) {
        // a gallery is a single chapter
        return [{ id: manga.id, title: manga.title, language: '' }];
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        // the photo swipe gallery names the full images, older posts only have the images in the content
        const gallery = [...body.querySelectorAll('.pswp-gallery__item[data-pswp-src]')];
        if (gallery.length) {
            return gallery.map(
                (element) => new URL(element.getAttribute('data-pswp-src'), uri).href,
            );
        }
        return [...body.querySelectorAll('div.entry-content source')]
            .map(
                (element) =>
                    element.getAttribute('data-pagespeed-lazy-src') ||
                    element.getAttribute('data-src') ||
                    element.getAttribute('src'),
            )
            .filter((link) => link)
            .map((link) => new URL(link, uri).href);
    }
}

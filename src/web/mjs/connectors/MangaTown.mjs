import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

export default class MangaTown extends Connector {
    constructor() {
        super();
        super.id = 'mangatown';
        super.label = 'MangaTown';
        this.tags = ['manga', 'english'];
        this.url = 'https://www.mangatown.com';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.article_content h1');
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
                            concurrency: 3,
                            perSecond: 4,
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
        const uri = new URL(`/directory/0-0-0-0-0-0/${page}.htm`, this.url);
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        const mangas = [...body.querySelectorAll('li:has(a.manga_cover) p.title a')].map(
            (element) => ({
                id: this.getRootRelativeOrAbsoluteLink(element, uri.href),
                // the text may be shortened, the title attribute has the full name
                title: (element.title || element.textContent).trim(),
            }),
        );
        const numbers = [...body.querySelectorAll('div.next-page a')]
            .map((element) =>
                parseInt(((element.getAttribute('href') || '').match(/\/(\d+)\.htm/) || [])[1], 10),
            )
            .filter(Number.isFinite);
        const next = Boolean(
            body.querySelector('div.next-page a.next:not([href^="javascript"])') ||
            [...body.querySelectorAll('.page-nav a:not([href^="javascript"])')].some((element) =>
                /next/i.test(element.textContent),
            ),
        );
        return { mangas, last: Math.max(page, ...numbers), next };
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'ul.chapter_list li');
        return data
            .filter((element) => element.querySelector('a'))
            .map((element) => {
                const link = element.querySelector('a');
                let title = link.textContent.replace(manga.title, '').trim();
                // the volume and the name of the chapter follow the link, next to the date (span.time) and a badge (span.new)
                for (const span of element.querySelectorAll('span:not(.time):not(.new)')) {
                    const text = span.textContent.trim();
                    if (/^Vol \d+/i.test(text)) {
                        title = '[' + text + '] ' + title;
                    } else if (text) {
                        title = title + ' ' + text;
                    }
                }
                return {
                    id: this.getRootRelativeOrAbsoluteLink(link, request.url),
                    title: title.trim(),
                    language: '',
                };
            });
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        // a chapter is read page by page (one image on every page of the select), or as a long strip
        const options = [
            ...body.querySelectorAll('select#top_chapter_list ~ div.page_select option'),
        ].filter(
            (option) =>
                !/featured/i.test(option.textContent) &&
                !(option.getAttribute('value') || '').endsWith('featured.html'),
        );
        if (options.length) {
            return options.map((option) =>
                this.createConnectorURI(new URL(option.getAttribute('value'), uri).href),
            );
        }
        return [...body.querySelectorAll('div#viewer source[src]')].map((element) =>
            this.createConnectorURI({ image: new URL(element.getAttribute('src'), uri).href }),
        );
    }

    async _handleConnectorURI(payload) {
        let image = payload.image;
        if (!image) {
            const pageData = await this.fetchDOM(
                new Request(payload, this.requestOptions),
                'div#viewer source[src]',
            );
            image = new URL(pageData[0].getAttribute('src'), payload).href;
        }
        const request = new Request(image, this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        const response = await fetch(request);
        const data = await this._blobToBuffer(await response.blob());
        this._applyRealMime(data);
        return data;
    }
}

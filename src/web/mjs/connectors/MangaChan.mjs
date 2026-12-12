import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * The "multichan" websites (Manga-chan, Hentai-chan, Yaoi-chan) as the theme of Keiyoushi reads them: the list from the
 * catalog pages (20 a page), the chapters from the table of the manga page, and the pictures from the list "fullimg" in
 * the page of the chapter (no window needed).
 */
const FULL_IMAGES = /fullimg["']?\s*:\s*\[([^\]]*)\]/;

export default class MangaChan extends Connector {
    constructor() {
        super();
        super.id = 'mangachan';
        super.label = 'Манга-тян (Manga-chan)';
        this.tags = ['manga', 'russian'];
        this.url = 'https://im.manga-chan.me';
        this.path = '/catalog';
        // the rows of the chapters below the two of the head (or the links of the chapters themselves)
        this.queryChapters = 'table.table_cha tr:nth-child(n+3)';
        if (new.target === MangaChan) {
            // the robots.txt of the main domain names the current host of the website
            this.hub = {
                url: 'https://manga-chan.me/robots.txt',
                domains: /^https:\/\/[\w-]+\.manga-chan\.me$/,
            };
        }
    }

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, 'div#info_wrap div.name_row h1 a.title_top_a');
        let id = this.getRootRelativeOrAbsoluteLink(data[0], this.url);
        let title = data[0].text.trim();
        return new Manga(this, id, title);
    }

    async _getMangas() {
        const first = await this.fetchDOM(this._catalogPage(1));
        const last = first.querySelector('div#pagination span a:last-of-type');
        const pageCount = (last && parseInt(last.textContent.trim())) || 1;
        const rest = await inParallel(
            pagesFrom(2, pageCount),
            async (page) =>
                this._mangasOf(await this.fetchDOM(this._catalogPage(page), undefined, 3)),
            // the website answers two requests a second
            { concurrency: 2, perSecond: 2, wait: this.wait.bind(this) },
        );
        return [this._mangasOf(first), ...rest].flat();
    }

    _catalogPage(page) {
        const uri = new URL(this.path, this.url);
        uri.searchParams.set('offset', (page - 1) * 20);
        return new Request(uri, this.requestOptions);
    }

    _mangasOf(dom) {
        return [...dom.querySelectorAll('div.content_row')]
            .map((row) => ({ row, link: row.querySelector('h2 > a') }))
            .filter(({ link }) => link)
            .map(({ row, link }) => ({
                id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                title: (row.getAttribute('title') || link.textContent).trim(),
            }));
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, this.queryChapters);
        return data
            .map((element) => (element.matches('a') ? element : element.querySelector('a')))
            .filter(Boolean)
            .map((element) => {
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: element.text
                        .replace(manga.title, '')
                        .trim()
                        .replace('Читать онлайн', manga.title),
                    language: 'ru',
                };
            });
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const request = new Request(uri, this.requestOptions);
        const response = await fetch(request);
        const html = await response.text();
        const list = html.match(FULL_IMAGES);
        if (!list) {
            throw new Error(
                `No pictures found in the chapter "${uri.href}" (status: ${response.status})`,
            );
        }
        return list[1]
            .split(',')
            .map((link) => link.trim().replace(/["']/g, ''))
            .filter(Boolean)
            .map((link) => this.createConnectorURI(this.getAbsolutePath(link, request.url)));
    }

    // the pictures want the website as referer (its current domain, see the hub)
    async _handleConnectorURI(payload) {
        const request = new Request(payload, this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        const response = await fetch(request);
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }
}

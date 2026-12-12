import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/**
 * The websites of the "chan" family (Yaoi-chan, Hentai-chan), as the theme multichan of Keiyoushi reads them: the list
 * from the pages of `this.path` (20 a page, `?offset=`), the chapters from the table of the page of a manga, and the
 * images from the `fullimg` list in the script of a chapter, without a window. The current domain is the host that the
 * robots.txt of the first of `this.domains` names. Keiyoushi asks for two pages a second at most.
 * (The connector Manga-chan has its own code; these websites share this class.)
 */
export class MultiChan extends Connector {
    constructor() {
        super();
        // the domains of the website, the robots.txt of the first one names the current host
        this.domains = [];
        this.path = '/manga/new';
    }

    canHandleURI(uri) {
        return (
            uri.origin === this.url ||
            this.domains.some(
                (domain) => uri.hostname === domain || uri.hostname.endsWith('.' + domain),
            )
        );
    }

    async _initializeConnector() {
        await this._followRobots();
        this.requestOptions.headers.set('x-referer', this.url + '/');
        return super._initializeConnector();
    }

    /**
     * The website moves from host to host; the line `Host:` of its robots.txt names the current one.
     */
    async _followRobots() {
        if (this.domains.length === 0) {
            return;
        }
        try {
            const request = new Request(
                `https://${this.domains[0]}/robots.txt`,
                this.requestOptions,
            );
            const response = await fetch(request, { signal: AbortSignal.timeout(10000) });
            const host = /^host:\s*(?:https?:\/\/)?([^\s/]+)/im.exec(await response.text());
            if (host && this.url !== 'https://' + host[1]) {
                console.log(
                    `${this.label}: robots.txt leads from ${this.url} to https://${host[1]}`,
                );
                this.url = 'https://' + host[1];
            }
        } catch (error) {
            console.warn(
                `${this.label}: the robots.txt of ${this.domains[0]} could not be read`,
                error,
            );
        }
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const dom = await this.fetchDOM(request);
        const heading = dom.querySelector('div#info_wrap div.name_row h1 a.title_top_a');
        const title = heading
            ? heading.textContent
            : dom.querySelector('title').textContent.split(' »')[0];
        return new Manga(this, uri.pathname, title.trim());
    }

    async _getMangas() {
        const first = await this._getMangasPage(0);
        // the last offset that the pagination links to
        const offsets = [...first.dom.querySelectorAll('a[href*="offset="]')].map((link) =>
            Number(new URL(link.href).searchParams.get('offset')),
        );
        const last = Math.max(0, ...offsets.filter((offset) => Number.isFinite(offset)));
        const pages = await inParallel(
            pagesFrom(1, Math.floor(last / 20)),
            (page) => this._getMangasPage(page * 20),
            { concurrency: 2, perSecond: 2, wait: this.wait.bind(this) },
        );
        const mangaList = [first, ...pages].flatMap((page) => page.mangas);
        // the ids of the list are unique, a manga that moved up while the list was read comes twice
        return [...new Map(mangaList.map((manga) => [manga.id, manga])).values()];
    }

    async _getMangasPage(offset) {
        const uri = new URL(this.path, this.url);
        uri.searchParams.set('offset', offset);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions), undefined, 3);
        const mangas = [...dom.querySelectorAll('div.content_row')]
            .map((row) => {
                const link = row.querySelector('h2 > a');
                return link
                    ? {
                          id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                          title: (row.getAttribute('title') || link.textContent).trim(),
                      }
                    : undefined;
            })
            .filter(Boolean);
        return { dom, mangas };
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const rows = await this.fetchDOM(request, 'table.table_cha tr');
        // the first link of a row is the chapter, the rows of the head have none
        return rows
            .map((row) => row.querySelector('a'))
            .filter(Boolean)
            .map((element) => ({
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.textContent.replace(manga.title, '').trim() || manga.title,
            }));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        this.requestOptions.headers.set('x-referer', this.url + '/');
        return this._pagesOf(await (await fetch(request)).text());
    }

    /**
     * The images of a chapter: the list `"fullimg": [...]` in a script of its page.
     * @param {string} html
     * @returns {string[]}
     */
    _pagesOf(html) {
        const list = /["']?fullimg["']?\s*:\s*\[([^\]]*)\]/.exec(html);
        if (!list) {
            throw new Error(`${this.label}: the chapter has no images!`);
        }
        return list[1]
            .split(',')
            .map((url) => url.trim().replace(/^["']|["']$/g, ''))
            .filter((url) => url.length > 0);
    }
}

export default class YaoiChan extends MultiChan {
    constructor() {
        super();
        super.id = 'yaoichan';
        super.label = 'Яой-тян (Yaoi-chan)';
        this.tags = ['hentai', 'russian'];
        this.url = 'https://yaoi-chan.me';
        this.domains = ['yaoi-chan.me'];
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }
}

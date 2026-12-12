import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

export default class MangaNel extends Connector {
    constructor() {
        super();
        super.id = 'manganel';
        super.label = 'Manganato';
        this.tags = ['manga', 'webtoon', 'english'];
        this.url = 'https://www.saiyanmanga.com';

        this.path = '/manga-list/latest-manga';
        // the current layout (div.grid > div.group) and the legacy layout of the older mirrors
        this.queryMangas =
            'div.grid > div.group h3 a, div.list-comic-item-wrap h3 a, div.list-truyen-item-wrap h3 a';
        this.queryMangaTitle =
            'div.relative.overflow-hidden:has(h1) h1, div.manga-info-top h1, div.panel-story-info h1, div.panel-story-info h2';
        this.queryPagination =
            'nav[aria-label="Pagination"] a[href*="page="], div.group_page a[href*="page="], div.group-page a[href*="page="]';
    }

    async _getMangaFromURI(uri) {
        const id = '/manga/' + this._slug(uri.pathname);
        const request = new Request(new URL(id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, this.queryMangaTitle);
        return new Manga(this, id, data[0].textContent.trim());
    }

    // the manga is addressed by its slug (/manga/<slug>, also from a link into one of its chapters)
    _slug(pathname) {
        const segments = pathname.split('/').filter((segment) => segment);
        return segments[0] === 'manga' && segments[1] ? segments[1] : segments.pop();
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
        const uri = new URL(this.path + '?page=' + page, this.url);
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        const mangas = [...body.querySelectorAll(this.queryMangas)].map((element) => ({
            id: '/manga/' + this._slug(new URL(element.getAttribute('href'), uri).pathname),
            title: element.textContent.trim(),
        }));
        const numbers = [...body.querySelectorAll(this.queryPagination)]
            .map((element) =>
                parseInt(new URL(element.getAttribute('href'), uri).searchParams.get('page'), 10),
            )
            .filter(Number.isFinite);
        const next = [...body.querySelectorAll('nav[aria-label="Pagination"] a')].some(
            (element) =>
                /next/i.test(element.getAttribute('aria-label') || '') ||
                /next/i.test(element.textContent),
        );
        return { mangas, last: Math.max(page, ...numbers), next };
    }

    async _getChapters(manga) {
        // the chapters come from the API of the website, as the reader of the website loads them
        const slug = this._slug(manga.id);
        const uri = new URL(`/api/manga/${slug}/chapters?limit=-1`, this.url);
        const request = new Request(uri, this.requestOptions);
        request.headers.set('x-referer', new URL('/manga/' + slug, this.url).href);
        request.headers.set('accept', 'application/json, text/plain, */*');
        const result = await this.fetchJSON(request);
        if (!result.success || !result.data) {
            return [];
        }
        return (result.data.chapters || [])
            .filter((chapter) => chapter.chapter_slug && chapter.chapter_name)
            .map((chapter) => ({
                id: `/manga/${slug}/${chapter.chapter_slug}`,
                title: chapter.chapter_name.trim(),
                language: '',
            }));
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        const content = [...dom.querySelectorAll('script')]
            .map((script) => script.textContent)
            .filter((text) => /cdns\s*=/.test(text))
            .join('\n');
        const cdns = [...this._array(content, 'cdns'), ...this._array(content, 'backupImage')];
        const images = this._array(content, 'chapterImages');
        if (!dom.querySelector('div[data-page]') && cdns.length && images.length) {
            // the reader puts the image paths on the first CDN, the others are mirrors when it fails
            const servers = [...new Set(cdns.map((cdn) => new URL(cdn, this.url).origin))];
            return images.map((path) => {
                const pathname = ('/' + path).replace(/\/\/+/g, '/');
                return this.createConnectorURI({
                    url: servers[0] + pathname,
                    mirrors: servers.slice(1).map((server) => server + pathname),
                });
            });
        }
        const elements = [
            ...dom.querySelectorAll(
                'div[data-page] > source, div.container-chapter-reader > source',
            ),
        ];
        return elements.map((element) =>
            this.createConnectorURI({
                url: new URL(element.getAttribute('data-src') || element.getAttribute('src'), uri)
                    .href,
                mirrors: [],
            }),
        );
    }

    // the entries of a JavaScript array literal (var <name> = ["...", "..."]) in the scripts of the reader
    _array(content, name) {
        const match = content.match(new RegExp(name + '\\s*=\\s*\\[([^\\]]+)\\]'));
        if (!match) {
            return [];
        }
        return match[1]
            .split(',')
            .map((entry) =>
                entry
                    .trim()
                    .replace(/^["']|["']$/g, '')
                    .replace(/\\\//g, '/')
                    .replace(/\/$/, ''),
            )
            .filter((entry) => entry);
    }

    async _handleConnectorURI(payload) {
        // a string is the payload of an older version: the image without mirrors
        const links =
            typeof payload === 'string' ? [payload] : [payload.url, ...(payload.mirrors || [])];
        let failure;
        for (const link of links) {
            try {
                const request = new Request(link, this.requestOptions);
                request.headers.set('x-referer', this.url + '/');
                const response = await fetch(request);
                if (response.ok) {
                    const data = await this._blobToBuffer(await response.blob());
                    this._applyRealMime(data);
                    return data;
                }
                failure = new Error(
                    `Failed to receive the image "${link}" (status: ${response.status})`,
                );
            } catch (error) {
                failure = error;
            }
        }
        throw failure;
    }
}

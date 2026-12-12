import { MultiChan } from './YaoiChan.mjs';

/**
 * Hentai-chan, as the extension of Keiyoushi (ru/henchan, theme multichan) reads it: the list from /manga/newest, the
 * chapters of a gallery from its /related/ page (the galleries that belong together, page by page), and the images from
 * its /online/ page. A gallery without related ones, or one of the old exhentai copies, is a chapter of its own.
 */
export default class HenChan extends MultiChan {
    constructor() {
        super();
        super.id = 'henchan';
        super.label = 'Хентай-тян! (Hentai-chan)';
        this.tags = ['hentai', 'russian'];
        this.url = 'https://xxl.hentaichan.live';
        this.domains = ['hentaichan.live', 'h-chan.me'];
        this.path = '/manga/newest';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    /**
     * The same gallery in another section of the website: /manga/<id>.html, /related/<id>.html, /online/<id>.html.
     * @param {string} section
     * @param {string} path
     * @returns {URL}
     */
    _sectionURL(section, path) {
        const uri = new URL(path, this.url);
        uri.pathname = uri.pathname.replace(/^\/[^/]+/, '/' + section);
        return uri;
    }

    async _getChapters(manga) {
        const single = [{ id: manga.id, title: manga.title }];
        const page = await this.fetchDOM(
            new Request(new URL(manga.id, this.url), this.requestOptions),
        );
        // the old exhentai copies (a blurred cover) have no related galleries
        const cover = page.querySelector('#cover');
        if (cover && /\/manganew_thumbs_blur\//.test(cover.getAttribute('src') || '')) {
            return single;
        }

        const response = await fetch(
            new Request(this._sectionURL('related', manga.id), this.requestOptions),
        );
        // the website answers 404 for a gallery without related ones
        if (response.status === 404) {
            return single;
        }
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${response.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        let dom = this.createDOM(await response.text());
        // led to the page of the gallery: one chapter
        const end = new URL(response.url);
        if (end.pathname.startsWith('/manga/')) {
            const heading = dom.querySelector('a.title_top_a');
            return [
                { id: end.pathname, title: heading ? heading.textContent.trim() : manga.title },
            ];
        }
        // "... похожий на <title>": nothing related, the gallery itself
        const alone = [...dom.querySelectorAll('#right > div')].find((div) =>
            [...div.childNodes].some(
                (node) =>
                    node.nodeType === Node.TEXT_NODE && node.textContent.includes('похожий на'),
            ),
        );
        if (alone) {
            const link = dom.querySelector('#left > div > a');
            const title = alone.textContent.split(' похожий на ').pop().trim();
            return [
                {
                    id: link ? this.getRootRelativeOrAbsoluteLink(link, this.url) : manga.id,
                    title: title || manga.title,
                },
            ];
        }

        const chapters = [];
        for (let base = response.url, run = true; run;) {
            chapters.push(
                ...[...dom.querySelectorAll('.related h2 a')].map((link) => ({
                    id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                    title: (link.getAttribute('title') || link.textContent).trim(),
                })),
            );
            const next = [...dom.querySelectorAll('div#pagination_related a')].find((link) =>
                link.textContent.includes('Вперед'),
            );
            run = Boolean(next && next.getAttribute('href'));
            if (run) {
                await this.wait(500);
                base = new URL(next.getAttribute('href'), base).href;
                dom = await this.fetchDOM(new Request(base, this.requestOptions));
            }
        }
        // the related galleries come from the oldest to the newest
        return chapters.reverse();
    }

    async _getPages(chapter) {
        // the images are on the /online/ page of a gallery (older chapter ids name it already)
        const request = new Request(this._sectionURL('online', chapter.id), this.requestOptions);
        this.requestOptions.headers.set('x-referer', this.url + '/');
        return this._pagesOf(await (await fetch(request)).text());
    }
}

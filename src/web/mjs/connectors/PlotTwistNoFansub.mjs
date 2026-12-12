import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/**
 * The website left the theme Clarity Manga Reader for a library of its own on WordPress (wp-manga): the series are read
 * from its library, the chapters from the page of a series and its AJAX endpoint, as the extension of Keiyoushi reads them.
 */
export default class PlotTwistNoFansub extends Connector {
    constructor() {
        super();
        super.id = 'plottwistnofansub';
        super.label = 'Plot Twist No Fansub';
        this.tags = ['manga', 'high-quality', 'spanish', 'scanlation'];
        this.url = 'https://plotnofansub.com';
        this.links = {
            login: 'https://plotnofansub.com/wp-login.php',
        };
        this.queryMangas = 'div.manga-grid-v2 figure';
        this.queryNextPage = 'a.next.page-numbers, a.next';
        this.queryChapters = 'a.mn-detail-chapter-item';
        this.queryPages = [
            'div.reading-content source',
            'source.wp-manga-chapter-img',
            '.chapter-content source',
            'source.attachment-full',
            'div.pg-box source, div.page-break source',
        ];
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [title] = await this.fetchDOM(request, 'h1.mn-detail-title, .post-title h1');
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const uri = new URL(
                page > 1 ? `/biblioteca3/page/${page}/` : '/biblioteca3/',
                this.url,
            );
            uri.searchParams.set('m_orderby', 'views3');
            const body = await this.fetchDOM(new Request(uri, this.requestOptions));
            const mangas = [...body.querySelectorAll(this.queryMangas)]
                .map((figure) => {
                    const link = figure.querySelector('a[href]');
                    const caption = figure.querySelector('figcaption');
                    return !link
                        ? undefined
                        : {
                              id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                              title: (link.title || (caption ? caption.textContent : '')).trim(),
                          };
                })
                .filter((manga) => manga && manga.title);
            mangaList.push(...mangas);
            run = mangas.length > 0 && !!body.querySelector(this.queryNextPage);
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const page = await this.fetchDOM(request);
        const chapters = new Map();
        const add = (links) => {
            for (const link of links) {
                const id = this.getRootRelativeOrAbsoluteLink(link, this.url);
                if (id && !chapters.has(id)) {
                    const number = link.querySelector('.mn-detail-chapter-name');
                    const extend = link.querySelector('.mn-detail-chapter-extend');
                    const title = [
                        'Capítulo ' + (number ? number.textContent.trim() : ''),
                        extend ? extend.textContent.trim() : '',
                    ]
                        .filter(Boolean)
                        .join(' - ');
                    chapters.set(id, { id, title: title.trim() });
                }
            }
        };
        // the most recent chapters are on the page, the others come from the AJAX endpoint (its first page repeats them)
        add(page.querySelectorAll(this.queryChapters));
        const mangaid = this._getMangaID(page);
        if (mangaid) {
            // pages that bring nothing new end the list (the endpoint does not always tell whether more follow)
            for (let number = 1, idle = 0; idle < 2 && number < 1000; number++) {
                const before = chapters.size;
                const { html, more } = await this._getChaptersFromPage(mangaid, number);
                add(this.createDOM(html).querySelectorAll(this.queryChapters));
                idle = chapters.size > before ? 0 : idle + 1;
                if (!html.trim() || (!more && idle > 0)) {
                    break;
                }
            }
        }
        return [...chapters.values()];
    }

    _getMangaID(page) {
        const button = page.querySelector('#mn-detail-load-more');
        if (button && button.dataset.manga) {
            return button.dataset.manga;
        }
        const scripts = [...page.querySelectorAll('script')].map((script) => script.textContent);
        for (const pattern of [/mnWpMangaId\s*=\s*(\d+)/, /"manga_id"\s*:\s*"(\d+)"/]) {
            const match = scripts.map((script) => script.match(pattern)).find(Boolean);
            if (match) {
                return match[1];
            }
        }
        return undefined;
    }

    async _getChaptersFromPage(mangaid, page) {
        const uri = new URL('/wp-admin/admin-ajax.php', this.url);
        const request = new Request(uri, {
            ...this.requestOptions,
            method: 'POST',
            body: new URLSearchParams({
                action: 'plot_load_chapters',
                manga_id: mangaid,
                page: page,
            }).toString(),
        });
        request.headers.set('x-origin', this.url);
        request.headers.set('x-referer', this.url + '/');
        request.headers.set('content-type', 'application/x-www-form-urlencoded; charset=UTF-8');
        try {
            const { data } = await this.fetchJSON(request);
            return { html: (data && data.html) || '', more: Boolean(data && data.has_more) };
        } catch {
            return { html: '', more: false };
        }
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const page = await this.fetchDOM(request);
        const images =
            this.queryPages
                .map((query) => [...page.querySelectorAll(query)])
                .find((list) => list.length) || [];
        return images.map((image) => {
            const source =
                image.getAttribute('data-src') ||
                image.getAttribute('data-lazy-src') ||
                (image.getAttribute('srcset') || '').trim().split(/\s+/)[0] ||
                image.getAttribute('src');
            return this.getAbsolutePath(source.trim(), request.url);
        });
    }
}

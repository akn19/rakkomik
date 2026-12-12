import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Manga Tube is a Laravel application with a JSON API under /api. The API answers with a page of its own check
 * (`window.__challange`) until the script of that page has answered it: the page is opened in a window of the website,
 * its script passes the check, and the request is sent again with the cookie of the website.
 */

// Waits in a window of the website until its script has passed the check (the page loads itself again then).
const CHECK_DONE_SCRIPT = `
    new Promise((resolve) => {
        const started = Date.now();
        const look = () => {
            if (typeof window.__challange === 'undefined' || Date.now() - started > 30000) {
                resolve(true);
            } else {
                setTimeout(look, 500);
            }
        };
        look();
    })
`;
export default class MangaTube extends Connector {
    constructor() {
        super();
        super.id = 'mangatube';
        super.label = 'MangaTube';
        this.tags = ['manga', 'german'];
        this.url = 'https://manga-tube.me';
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.match(/\/series\/([^/]+)/)[1];
        const { data } = await this.fetchAPI(`/api/manga/${slug}`, slug);
        return new Manga(this, slug, data.manga.title.trim());
    }

    // the catalog has no list of its own: the search without a text pages through all series
    async _getMangas() {
        const mangas = [];
        for (let page = 1, run = true; run; page++) {
            const { data } = await this.fetchAPI(`/api/manga/search?page=${page}`);
            const entries = (data || []).map((entry) => ({
                id: entry.slug || entry.url.split('/').pop(),
                title: entry.title.trim(),
            }));
            mangas.push(...entries);
            run = entries.length > 0;
        }
        return mangas;
    }

    async _getChapters(manga) {
        const { data } = await this.fetchAPI(`/api/manga/${manga.id}/chapters`, manga.id);
        return data.chapters.map((chapter) => {
            let title = chapter.volume > 0 ? `Vol. ${chapter.volume} ` : '';
            title += `Ch. ${chapter.number}`;
            title += chapter.subNumber > 0 ? `.${chapter.subNumber}` : '';
            title += chapter.name ? ` - ${chapter.name.trim()}` : '';
            return {
                id: String(chapter.id),
                title,
                language: 'de',
            };
        });
    }

    async _getPages(chapter) {
        // a chapter of the former website is a link to its reader: /series/<slug>/read/<id>/...
        const legacy = chapter.id.match(/\/read\/(\d+)/);
        const id = legacy ? legacy[1] : chapter.id;
        const { data } = await this.fetchAPI(
            `/api/manga/${chapter.manga.id}/chapter/${id}`,
            chapter.manga.id,
        );
        return data.chapter.pages
            .sort((a, b) => a.page - b.page)
            .map((page) => page.url || page.alt_source)
            .filter(Boolean);
    }

    /**
     * A request of the API, which a series' requests send as if from the page of the series.
     * @param {string} path
     * @param {string} [slug] the series the request is about
     * @param {boolean} [retry] whether the check of the website may be passed (once)
     */
    async fetchAPI(path, slug, retry = true) {
        const request = new Request(new URL(path, this.url), this.requestOptions);
        request.headers.set('accept', 'application/json');
        if (slug) {
            request.headers.set('x-referer', `${this.url}/series/${slug}`);
            request.headers.set('use-parameter', 'manga_slug');
        }
        const response = await fetch(request);
        const text = await response.text();
        const challenge = text.match(/_challange = (.+?);/);
        if (challenge && retry) {
            await this.passChallenge();
            return this.fetchAPI(path, slug, false);
        }
        if (!response.ok || challenge) {
            throw new Error(
                `Failed to receive content from "${request.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        return JSON.parse(text);
    }

    async passChallenge() {
        try {
            await Engine.Request.fetchUI(
                new Request(this.url + '/', this.requestOptions),
                CHECK_DONE_SCRIPT,
                45000,
            );
        } catch (error) {
            // the page loads itself again once it passed, which may take the window from the script
            if (
                !/WebFrame was removed|frame was destroyed/i.test(
                    String(error && (error.message || error)),
                )
            ) {
                throw error;
            }
        }
    }
}

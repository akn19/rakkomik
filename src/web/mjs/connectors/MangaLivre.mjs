import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// MangaLivre became ToonLivre (toonlivre.net), a website of its own with an API: read as the ToonLivre extension of
// Keiyoushi reads it (the Leitor make of mangalivre.net is gone)
export default class MangaLivre extends Connector {
    constructor() {
        super();
        super.id = 'mangalivre';
        super.label = 'Manga Livre';
        this.tags = ['manga', 'webtoon', 'portuguese'];
        this.url = 'https://toonlivre.net';
        // the API answers nothing useful unless the request asks for Portuguese
        this.requestOptions.headers.set('Accept-Language', 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7');
    }

    _apiRequest(path, referer, body) {
        const request = new Request(new URL('/api/' + path, this.url), {
            ...this.requestOptions,
            method: body ? 'POST' : 'GET',
            body: body ? JSON.stringify(body) : undefined,
        });
        request.headers.set('accept', 'application/json');
        request.headers.set('x-requested-with', 'XMLHttpRequest');
        request.headers.set('x-referer', referer || this.url + '/');
        if (body) {
            request.headers.set('content-type', 'application/json');
        }
        return request;
    }

    async _getMangaFromURI(uri) {
        // `/<slug>`, `/manga/<slug>` or `/read/<slug>/<chapter>`
        const segments = uri.pathname.split('/').filter(Boolean);
        const slug =
            segments[0] === 'read'
                ? segments[1]
                : segments[0] === 'manga'
                  ? segments.pop()
                  : segments[0];
        const data = await this.fetchJSON(
            this._apiRequest('manga-by-slug/' + encodeURIComponent(slug)),
        );
        return new Manga(this, data.id, data.title.trim());
    }

    async _getMangas() {
        const mangas = [];
        for (let page = 1, run = true; run; page++) {
            const query = new URLSearchParams({
                page,
                limit: 24,
                sortBy: 'title',
                sortOrder: 'asc',
            });
            const data = await this.fetchJSON(this._apiRequest('mangas/search?' + query));
            const entries = (data.mangas || []).map((manga) => ({
                id: manga.id,
                title: manga.title.trim(),
            }));
            mangas.push(...entries);
            run = entries.length > 0 && Boolean(data.pagination && data.pagination.hasNextPage);
            // the website takes two requests in a second
            await this.wait(500);
        }
        const seen = new Set();
        return mangas.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        // the slug the website gives a manga also takes its id
        const data = await this.fetchJSON(
            this._apiRequest('manga-by-slug/' + encodeURIComponent(manga.id)),
        );
        return (data.chapters || []).map((chapter) => ({
            id: chapter.id,
            title: `Capítulo ${chapter.number}`,
        }));
    }

    async _getPages(chapter) {
        // the reader of the chapter (`/<slug>/<number>`), where the website asks from
        const number = chapter.title.replace(/^\D+/, '');
        const referer = new URL(`/${this._slugify(chapter.manga.title)}/${number}`, this.url).href;
        const request = this._apiRequest('reader/chapter/access', referer, {
            mangaId: chapter.manga.id,
            chapterId: chapter.id,
            turnstileToken: null,
        });
        const response = await this._countedFetch(request);
        if (response.status === 403) {
            // the website then wants the token of a Turnstile check (a captcha), which is not solved here
            throw new Error(`${this.label} asks for a captcha to open "${chapter.title}".`);
        }
        const data = await response.json();
        if (!response.ok) {
            throw new Error(
                data.error ||
                    `${this.label} refused "${chapter.title}" (status: ${response.status})`,
            );
        }
        return data.chapter.pages;
    }

    // the slug of a title as the website makes it (the address of its reader)
    _slugify(title) {
        return (title || '')
            .normalize('NFD')
            .replace(/\p{Diacritic}/gu, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/(^-|-$)+/g, '');
    }
}

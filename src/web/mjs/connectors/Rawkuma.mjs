import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// Rawkuma (rawkuma.net) runs the WordPress theme Natsu ID, as the NatsuId multisrc of Keiyoushi reads it: the list is the
// advanced search of the website (admin-ajax, with the nonce of its search form), the chapters of a manga come from
// admin-ajax as well (by the id of the manga in the API of WordPress), the images are in the page of a chapter.
const AJAX = '/wp-admin/admin-ajax.php';

export default class Rawkuma extends Connector {
    constructor() {
        super();
        super.id = 'rawkuma';
        super.label = 'Rawkuma';
        this.tags = ['manga', 'raw', 'japanese'];
        this.url = 'https://rawkuma.net';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangaFromURI(uri) {
        const [title] = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            'h1[itemprop="name"]',
        );
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    async _getMangas() {
        const nonce = await this._getNonce();
        const mangas = [];
        const seen = new Set();
        for (let page = 1, run = true; run; page++) {
            const entries = await this._getMangasFromPage(nonce, page);
            const fresh = entries.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
            mangas.push(...fresh);
            // the last page has no entries (a page that names only known ones is the last as well)
            run = fresh.length > 0;
        }
        return mangas;
    }

    // a page of the advanced search, sorted by title (the fields of the search form, as Keiyoushi sends them)
    async _getMangasFromPage(nonce, page) {
        const body = new URLSearchParams({
            nonce,
            inclusion: 'OR',
            exclusion: 'OR',
            page: String(page),
            genre: '[]',
            genre_exclude: '[]',
            author: '[]',
            artist: '[]',
            project: '0',
            type: '[]',
            status: '[]',
            order: 'asc',
            orderby: 'title',
            query: '',
        });
        const request = new Request(new URL(AJAX + '?action=advanced_search', this.url), {
            ...this.requestOptions,
            method: 'POST',
            body,
        });
        const links = await this.fetchDOM(request, 'div > a[href*="/manga/"]:has(> source)');
        return links.map((link) => ({
            id: this.getRootRelativeOrAbsoluteLink(link, this.url),
            title: (
                link.querySelector('source').getAttribute('alt') ||
                link.title ||
                link.textContent
            ).trim(),
        }));
    }

    async _getNonce() {
        const uri = new URL(AJAX, this.url);
        uri.searchParams.set('type', 'search_form');
        uri.searchParams.set('action', 'get_nonce');
        const [input] = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            'input[name="search_nonce"]',
        );
        if (!input || !input.value) {
            throw new Error(`The search of ${this.label} has no nonce.`);
        }
        return input.value;
    }

    async _getChapters(manga) {
        const id = await this._getMangaId(manga);
        const uri = new URL(AJAX, this.url);
        uri.searchParams.set('manga_id', id);
        // a page above 3 loads the hidden chapters as well (keiyoushi: chapterListUrl)
        uri.searchParams.set('page', 99 + Math.floor(Math.random() * 9900));
        uri.searchParams.set('action', 'chapter_list');
        const links = await this.fetchDOM(new Request(uri, this.requestOptions), 'div a:has(time)');
        return links.map((link) => {
            const label = link.querySelector('span') || link;
            const own = [...label.childNodes]
                .filter((node) => node.nodeType === 3) // the own text, without the text of its children
                .map((node) => node.textContent)
                .join('')
                .trim();
            return {
                id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                title: own || label.textContent.trim(),
            };
        });
    }

    // the id of a manga in the API of WordPress, or else in the page of the manga (its gallery asks for the chapters)
    async _getMangaId(manga) {
        const slug = manga.id.split('/').filter(Boolean).pop();
        const api = new URL('/wp-json/wp/v2/manga', this.url);
        api.searchParams.set('slug[]', slug);
        api.searchParams.set('_fields', 'id');
        try {
            const [entry] = await this.fetchJSON(new Request(api, this.requestOptions));
            if (entry && entry.id) {
                return entry.id;
            }
        } catch (error) {
            console.warn(`The API of ${this.label} does not name the manga "${slug}":`, error);
        }
        const [gallery] = await this.fetchDOM(
            new Request(new URL(manga.id, this.url), this.requestOptions),
            '#gallery-list[hx-get]',
        );
        const match = gallery && gallery.getAttribute('hx-get').match(/manga_id=(\d+)/);
        if (!match) {
            throw new Error(`The page of "${manga.title}" names no id of the manga.`);
        }
        return match[1];
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const images = await this.fetchDOM(request, 'section[data-image-data] source');
        return images.map((image) => this.getAbsolutePath(image, request.url));
    }
}

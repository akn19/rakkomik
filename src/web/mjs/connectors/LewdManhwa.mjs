import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/**
 * The JSON values in the flight answer of a Next.js page (rows `<id>:<json>`), as the page asked for with the header
 * `RSC: 1` hands them out; rows that are no JSON (modules, hints, text) are left out.
 * @param {string} text
 * @returns {*[]}
 */
function flightValues(text) {
    return text.split('\n').flatMap((row) => {
        const value = row.slice(row.indexOf(':') + 1);
        if (/^[A-Z]/.test(value)) {
            return [];
        }
        try {
            return [JSON.parse(value)];
        } catch {
            return [];
        }
    });
}

// the first object in the values that has the key (Keiyoushi: extractNextJs)
function findWithKey(value, key) {
    if (!value || typeof value !== 'object') {
        return undefined;
    }
    if (!Array.isArray(value) && key in value) {
        return value;
    }
    for (const child of Object.values(value)) {
        const found = findWithKey(child, key);
        if (found) {
            return found;
        }
    }
    return undefined;
}

/**
 * The website (a Next.js app) as the Toonz extension of Keiyoushi reads it: the catalog pages (/webtoons) list the
 * series, the page of a series names its comic id for the chapters of the API (/api/comics/<id>/chapters), and the
 * flight data of a chapter page holds its images.
 */
export default class LewdManhwa extends Connector {
    constructor() {
        super();
        super.id = 'lewdmanhwa';
        super.label = 'LewdManhwa';
        this.tags = ['hentai', 'english'];
        this.url = 'https://lewdmanhwa.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');

        this.path = '/webtoons';
    }

    async _getMangaFromURI(uri) {
        // a series (/webtoon/<slug>) or one of its chapters (/webtoon/<slug>/chapter/<number>)
        const [, type, slug] = uri.pathname.split('/');
        const id = `/${type}/${slug}`;
        const request = new Request(new URL(id, this.url), this.requestOptions);
        const [title] = await this.fetchDOM(request, 'h1');
        return new Manga(this, id, title.textContent.trim());
    }

    async _getMangas() {
        const mangas = new Map();
        for (let page = 1, run = true; run; page++) {
            const before = mangas.size;
            const items = await this._getMangasFromPage(page);
            items.forEach((manga) => mangas.set(manga.id, manga));
            // a page past the last one adds nothing
            run = mangas.size > before;
        }
        return [...mangas.values()];
    }

    async _getMangasFromPage(page) {
        const uri = new URL(this.path, this.url);
        uri.searchParams.set('page', page);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        // the covers of the series (late parts of the page are streamed in hidden chunks, querySelectorAll finds them too)
        return [...dom.querySelectorAll('source[data-cover]')].flatMap((cover) => {
            // the link around the cover, or the one next to it
            let link = cover.closest('a[href]');
            for (let node = cover.parentElement; !link && node; node = node.parentElement) {
                link = node.querySelector(':scope > a[href]');
            }
            const title = (cover.getAttribute('alt') || '').trim();
            if (!link || !title) {
                return [];
            }
            const [, type, slug] = new URL(link.getAttribute('href'), this.url).pathname.split('/');
            return slug ? [{ id: `/${type}/${slug}`, title }] : [];
        });
    }

    async _getChapters(manga) {
        // the comic id is only in the data of the page of the series
        const path = manga.id.replace(/\/+$/, '');
        const scripts = await this.fetchDOM(
            new Request(new URL(path, this.url), this.requestOptions),
            'script',
        );
        const comicId = scripts
            .map((script) => (script.textContent.match(/comicId[^:]*:(\d+)/) || [])[1])
            .find(Boolean);
        if (!comicId) {
            throw new Error(`The comic id of "${manga.title}" was not found!`);
        }
        const request = new Request(
            new URL(`/api/comics/${comicId}/chapters`, this.url),
            this.requestOptions,
        );
        request.headers.set('accept', 'application/json');
        const { chapters } = await this.fetchJSON(request);
        return chapters.map((chapter) => {
            const number = parseFloat(chapter.chapterNumber);
            const label = Number.isNaN(number) ? chapter.chapterNumber : String(number);
            const name = (chapter.title || '').trim();
            return {
                id: `${path}/chapter/${chapter.slug.replace(/^chapter-/, '')}`,
                title: !name
                    ? `Chapter ${label}`
                    : /^(chapter|ch\.)/i.test(name)
                      ? name
                      : `Chapter ${label}: ${name}`,
                language: '',
            };
        });
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        request.headers.set('rsc', '1');
        request.headers.set('accept', '*/*');
        const response = await this._countedFetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${request.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const data = flightValues(await response.text())
            .map((value) => findWithKey(value, 'images'))
            .find((found) => found && Array.isArray(found.images));
        if (!data) {
            return [];
        }
        return data.images.map(
            ({ filename }) => new URL('/uploads/' + filename.replace(/^\/+/, ''), this.url).href,
        );
    }
}

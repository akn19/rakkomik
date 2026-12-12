import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * Milftoon Comics (milftoon.xxx), as the Milftoon extension of Keiyoushi reads it (src/en/milftoon of
 * keiyoushi/extensions-source, 2026-12): every page has its data in the script `window.__INITIAL_ROUTE_DATA__={...}`,
 * the library (/manga_list/all?page=<n>), a comic with its chapters (/comics/<slug>) and the images of a chapter
 * (/comics/<slug>/<chapter>; the first chapter is the comic itself).
 */

export default class MilfToon extends Connector {
    constructor() {
        super();
        super.id = 'milftoon';
        super.label = 'Milftoon Comics';
        this.tags = ['porn', 'english'];
        this.url = 'https://milftoon.xxx';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    // the data of a page: the object after `window.__INITIAL_ROUTE_DATA__=`, up to its closing brace
    async _getRouteData(uri) {
        const scripts = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            'script:not([src])',
        );
        const script = scripts
            .map((element) => element.textContent)
            .find((text) => text.includes('window.__INITIAL_ROUTE_DATA__='));
        const start = script
            ? script.indexOf('{', script.indexOf('window.__INITIAL_ROUTE_DATA__='))
            : -1;
        if (start < 0) {
            throw new Error(`The page "${uri}" holds no data of ${this.label}!`);
        }
        let depth = 0;
        let quoted = false;
        for (let index = start; index < script.length; index++) {
            const character = script[index];
            if (quoted) {
                if (character === '\\') {
                    index++;
                } else if (character === '"') {
                    quoted = false;
                }
            } else if (character === '"') {
                quoted = true;
            } else if (character === '{') {
                depth++;
            } else if (character === '}' && --depth === 0) {
                return JSON.parse(script.slice(start, index + 1));
            }
        }
        throw new Error(`The page "${uri}" holds no data of ${this.label}!`);
    }

    async _getMangaFromURI(uri) {
        const id = `/comics/${uri.pathname.split('/')[2]}`;
        const { auxiliary } = await this._getRouteData(new URL(id, this.url));
        return new Manga(this, id, auxiliary.title.trim());
    }

    async _getMangas() {
        const page = async (number) => {
            const uri = new URL('/manga_list/all', this.url);
            uri.searchParams.set('orderby', 'latest');
            uri.searchParams.set('page', number);
            return (await this._getRouteData(uri)).data;
        };
        const first = await page(1);
        const last = Math.ceil(first.total / Math.max(1, first.pageSize || first.items.length));
        const rest = await inParallel(pagesFrom(2, last), page, { wait: this.wait.bind(this) });
        const known = new Set();
        return [first, ...rest]
            .flatMap((data) => data.items || [])
            .filter((comic) => !known.has(comic.slug) && known.add(comic.slug))
            .map((comic) => ({ id: `/comics/${comic.slug}`, title: comic.title.trim() }));
    }

    async _getChapters(manga) {
        const { data, auxiliary } = await this._getRouteData(new URL(manga.id, this.url));
        // the chapter that the page of the comic shows keeps the address of the comic
        const landing = data.chapter ? data.chapter.slug : null;
        return [...auxiliary.chapters].reverse().map((chapter) => ({
            id: chapter.slug === landing ? manga.id : `${manga.id}/${chapter.slug}`,
            title: [chapter.name, chapter.nameExtend]
                .filter((name) => name && name.trim())
                .join(' ')
                .trim(),
        }));
    }

    async _getPages(chapter) {
        const { data } = await this._getRouteData(new URL(chapter.id, this.url));
        return data.pages.map((page) => page.src);
    }
}

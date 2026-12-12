import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * Sen Manga (raw.senmanga.com), as the Sen Manga extension of Keiyoushi (src/ja/senmanga) and HaruNeko read it: the
 * JSON of /api/ gives the list (directory?page=<n>), a manga with its chapters (manga/<slug>) and the images of a
 * chapter (read/<slug>/<chapter>). A manga is kept as /<slug>, a chapter as /<slug>/<chapter>, as the website named
 * them before it moved them under /manga/.
 */
export default class RawSenManga extends Connector {
    constructor() {
        super();
        super.id = 'rawsenmanga';
        super.label = 'RawSenManga';
        this.tags = ['manga', 'raw', 'japanese'];
        this.url = 'https://raw.senmanga.com';
        this.links = {
            login: 'https://raw.senmanga.com/login',
        };
        this.requestOptions.headers.set('x-referer', this.url + '/');
        this.requestOptions.headers.set('x-cookie', 'viewer=1');
    }

    async _api(path) {
        return this.fetchJSON(
            new Request(new URL('/api/' + path, this.url), this.requestOptions),
            3,
        );
    }

    async _getMangaFromURI(uri) {
        // /manga/<slug>/chapter-<n>/, or /<slug>/<n> as the website named it before
        const segments = uri.pathname.split('/').filter(Boolean);
        const slug = segments[0] === 'manga' ? segments[1] : segments[0];
        const data = await this._api('manga/' + encodeURIComponent(slug));
        return new Manga(this, '/' + data.slug, data.title.trim());
    }

    async _getMangas() {
        const page = (number) => this._api('directory?page=' + number);
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.totalPages || 1), page, {
            concurrency: 2,
            perSecond: 2,
        });
        const seen = new Set();
        return [first, ...rest]
            .flatMap((data) => data.series || [])
            .map((manga) => ({ id: '/' + manga.slug, title: manga.title.trim() }))
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const data = await this._api('manga' + manga.id);
        return (data.chapterList || []).map((chapter) => ({
            id: `/${data.slug}/${chapter.url}`,
            title: chapter.title.trim(),
            language: '',
        }));
    }

    async _getPages(chapter) {
        const { pages } = await this._api('read' + chapter.id);
        return (pages || []).map((link) => this.getAbsolutePath(link, this.url));
    }
}

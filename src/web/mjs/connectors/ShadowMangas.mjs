import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// ShadowMangas (shademanga.com), as HaruNeko reads it: everything comes from the API of the website, whose series and
// chapters are named by their public id. The list is asked 30 pages a minute at most (the limit of HaruNeko).
const PAGE_SIZE = 100;
const PACE = 2000;

export default class ShadowMangas extends Connector {
    constructor() {
        super();
        super.id = 'shadowmangas';
        super.label = 'ShadowMangas';
        this.tags = ['webtoon', 'spanish'];
        this.url = 'https://shademanga.com';
    }

    async _getMangaFromURI(uri) {
        // a series: /serie/<slug>
        const slug = uri.pathname.split('/').filter(Boolean).pop();
        const { publicId, titulo } = await this._fetchAPI(
            `series-locales/${encodeURIComponent(slug)}`,
        );
        return new Manga(this, publicId, titulo.trim());
    }

    async _getMangas() {
        const mangas = [];
        for (let page = 1, run = true; run; page++) {
            const data = await this._fetchAPI(`series-locales/?page=${page}&pageSize=${PAGE_SIZE}`);
            const series = (data || []).map(({ publicId, titulo }) => ({
                id: publicId,
                title: titulo.trim(),
            }));
            mangas.push(...series);
            run = series.length > 0;
            if (run) {
                await this.wait(PACE);
            }
        }
        return mangas;
    }

    async _getChapters(manga) {
        const chapters = await this._fetchAPI(`series-locales/${manga.id}/capitulos?todos=true`);
        return chapters.reverse().map(({ publicId, numeroCapitulo, titulo }) => ({
            id: publicId,
            title: ['Cap.', numeroCapitulo, titulo]
                .filter((segment) => `${segment ?? ''}`.trim())
                .join(' ')
                .replace(/\s+/g, ' ')
                .trim(),
        }));
    }

    async _getPages(chapter) {
        const { paginas } = await this._fetchAPI(
            `series-locales/${chapter.manga.id}/capitulos/${chapter.id}/paginas`,
        );
        return paginas;
    }

    _fetchAPI(endpoint) {
        return this.fetchJSON(
            new Request(new URL('/api/' + endpoint, this.url), this.requestOptions),
        );
    }
}

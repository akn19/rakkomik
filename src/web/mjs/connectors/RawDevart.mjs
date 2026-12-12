import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Rawdevart (rawdevart.art), as the Rawdevart extension of Keiyoushi (src/ja/rawdevartart on the rawspa theme) and
 * HaruNeko read it: everything comes from the JSON of /spa/. A manga is /g/ne<id> on the website and is kept by its
 * number, a chapter (/read/ne<id>/chapter-<number>) by its number.
 */
export default class RawDevart extends Connector {
    constructor() {
        super();
        super.id = 'rawdevart';
        super.label = 'Rawdevart';
        this.tags = ['manga', 'raw', 'japanese'];
        this.url = 'https://rawdevart.art';
        this.links = {
            login: 'https://rawdevart.art/login/',
        };
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _api(path) {
        return this.fetchJSON(
            new Request(new URL('/spa/' + path, this.url), this.requestOptions),
            3,
        );
    }

    async _getMangaFromURI(uri) {
        // /g/ne<id> (manga) or /read/ne<id>/chapter-<number> (chapter)
        const id = uri.pathname.split('/').filter(Boolean)[1].replace(/^ne/, '');
        const { detail } = await this._api('manga/' + id);
        return new Manga(this, String(detail.manga_id), detail.manga_name.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const data = await this._api('latest-manga?page=' + page);
            const mangas = (data.manga_list || []).map((manga) => ({
                id: String(manga.manga_id),
                title: manga.manga_name.trim(),
            }));
            mangaList.push(...mangas);
            run = mangas.length > 0 && data.pagi && data.pagi.button && data.pagi.button.next > 0;
        }
        const seen = new Set();
        return mangaList.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const { chapters } = await this._api('manga/' + manga.id);
        return (chapters || []).map((chapter) => {
            const number = String(chapter.chapter_number).replace(/\.0$/, '');
            const title = (chapter.chapter_title || '').trim();
            return {
                id: number,
                title: title ? `Ch. ${number} - ${title}` : `Chapter ${number}`,
                language: '',
            };
        });
    }

    async _getPages(chapter) {
        const { chapter_detail: detail } = await this._api(
            `manga/${chapter.manga.id}/${chapter.id}`,
        );
        return [...this.createDOM(detail.chapter_content).querySelectorAll('source[data-src]')].map(
            (image) => this.getAbsolutePath(image.dataset.src, detail.server || this.url),
        );
    }
}

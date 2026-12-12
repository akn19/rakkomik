import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel } from '../engine/Parallel.mjs';

/*
 * Drope Scan (beta.dropescan.com), as the DropeScan extension of Keiyoushi reads it (src/pt/dropescan of
 * keiyoushi/extensions-source, 2026-12): the library, the chapters and the images come from the API of the website
 * (api.dropescan.com/v1), the images from its bucket.
 */

const API = 'https://api.dropescan.com/v1';
const BUCKET = 'https://bucket-1.dropescan.com/';
// the size of a page of the library (Keiyoushi: PAGE_SIZE)
const PAGE_SIZE = 20;

export default class DropeScan extends Connector {
    constructor() {
        super();
        super.id = 'dropescan';
        super.label = 'Drope Scan';
        this.tags = ['manga', 'portuguese', 'scanlation'];
        this.url = 'https://beta.dropescan.com';
        this.language = 'pt';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _fetchAPI(path) {
        const request = new Request(API + path, this.requestOptions);
        request.headers.set('accept', 'application/json');
        // the API answers the website, another origin
        request.headers.set('x-origin', this.url);
        return this.fetchJSON(request);
    }

    async _getMangaFromURI(uri) {
        const id = uri.pathname.split('/')[2];
        const request = new Request(new URL(`/obras/${id}`, this.url), this.requestOptions);
        const dom = await this.fetchDOM(request);
        const meta = dom.querySelector('meta[property="og:title"]');
        const title = meta ? meta.content : dom.querySelector('h1, title').textContent;
        return new Manga(
            this,
            `/obras/${id}`,
            title.replace(/\s*[|–-]\s*Drope\s*Scan.*$/i, '').trim(),
        );
    }

    async _getMangas() {
        const page = (offset) => this._fetchAPI(`/obras?limit=${PAGE_SIZE}&offset=${offset}`);
        const first = await page(0);
        const offsets = [];
        for (let offset = first.data.length; offset < first.meta.total; offset += PAGE_SIZE) {
            offsets.push(offset);
        }
        const rest = await inParallel(offsets, page, { wait: this.wait.bind(this) });
        const known = new Set();
        return [first, ...rest]
            .flatMap((result) => result.data)
            .filter((obra) => !known.has(obra.ObraId) && known.add(obra.ObraId))
            .map((obra) => ({ id: `/obras/${obra.ObraId}`, title: obra.Title.trim() }));
    }

    async _getChapters(manga) {
        const obra = manga.id.split('/')[2];
        const { data } = await this._fetchAPI(`/obras/${obra}/chapters`);
        // the newest first, chapters without a number last (Keiyoushi: -1)
        const number = (chapter) => {
            const value = parseFloat(chapter.ChapterNumber);
            return Number.isFinite(value) ? value : -1;
        };
        return [...data.chapters]
            .sort((a, b) => number(b) - number(a))
            .map((chapter) => {
                const title = `Capítulo ${chapter.ChapterNumber}`;
                const name = (chapter.ChapterName || '').trim();
                return {
                    id: `/obras/${obra}/${chapter.ChapterId}/1`,
                    title: name && name !== title ? `${title} - ${name}` : title,
                };
            });
    }

    async _getPages(chapter) {
        const { data } = await this._fetchAPI(`/chapter/${chapter.id.split('/')[3]}`);
        return data.chapter.ChapterContent.map((page) => {
            const path =
                (page.variants && page.variants.high && page.variants.high.source) ||
                page.sourceHigh ||
                page.source;
            return new URL(path, BUCKET).href;
        });
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// Olympus Scanlation, as the Olympus Scanlation extension of Keiyoushi reads it
export default class OlympusScanlation extends Connector {
    constructor() {
        super();
        super.id = 'olympusscanlation';
        super.label = 'Olympus Scanlation';
        this.tags = ['webtoon', 'spanish'];
        this.url = 'https://olympusxyz.com';
        // the domain changes often, the page at pages.dev names the current one (og:url)
        this.hub = {
            url: 'https://olympus.pages.dev',
            domains: /^https:\/\/(?:www\.)?olympus[a-z0-9-]*\.[a-z]+$/,
        };
    }

    // the address of a series names its type and its slug: /series/comic-<slug>
    async _getMangaFromURI(uri) {
        let segment = uri.pathname.split('/')[2] || '';
        let type = segment.split('-')[0];
        let slug = segment.slice(type.length + 1);
        if (!slug) {
            throw new Error(`The link "${uri.href}" leads to no series!`);
        }
        let request = new Request(
            new URL(`/api/series/${slug}?type=${type}`, this.url),
            this.requestOptions,
        );
        let { data } = await this.fetchJSON(request);
        let id = JSON.stringify({ slug: data.slug, type: data.type || type });
        return new Manga(this, id, data.name.trim());
    }

    // all series in one answer, the novels are left out
    async _getMangas() {
        let request = new Request(new URL('/api/series/list', this.url), this.requestOptions);
        let { data } = await this.fetchJSON(request);
        return data
            .filter((series) => series.type === 'comic')
            .map((series) => {
                return {
                    id: JSON.stringify({ slug: series.slug, type: series.type }),
                    title: series.name.trim(),
                };
            });
    }

    async _getChapters(manga) {
        let chapterList = [];
        for (let page = 1, run = true; run; page++) {
            let { chapters, total } = await this._getChaptersFromPage(manga, page);
            chapterList.push(...chapters);
            run = chapters.length > 0 && total > chapterList.length;
        }
        return chapterList;
    }

    async _getChaptersFromPage(manga, page) {
        let { slug, type } = JSON.parse(manga.id);
        let uri = new URL(`/api/series/${slug}/chapters`, this.url);
        uri.searchParams.set('page', page);
        uri.searchParams.set('direction', 'desc');
        uri.searchParams.set('type', type || 'comic');
        let data = await this.fetchJSON(new Request(uri, this.requestOptions));
        return {
            chapters: data.data.map((chapter) => {
                return {
                    id: chapter.id,
                    title: ('Capitulo ' + chapter.name).trim(),
                };
            }),
            total: data.meta ? data.meta.total : 0,
        };
    }

    // the reader of a chapter is a plain document
    async _getPages(chapter) {
        let { slug, type } = JSON.parse(chapter.manga.id);
        let uri = new URL(`/capitulo/${chapter.id}/${type || 'comic'}-${slug}`, this.url);
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, 'main.strip div.panel > source');
        return data.map((image) => this.getAbsolutePath(image.getAttribute('src'), request.url));
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// Tempest Scans (juratempe.st), as HaruNeko reads it: the chapters and the images come from the RPC API of the website
// (`/api/rpc/<procedure>`, the arguments as `{ json }` in the body), which has no list of the mangas: a manga is added by
// its address (/explore/<slug>). A manga and a chapter are named by their slug.
export default class TempestScans extends Connector {
    constructor() {
        super();
        super.id = 'tempestscans';
        super.label = 'Tempest Scans';
        this.tags = ['manga', 'turkish'];
        this.url = 'https://juratempe.st';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangaFromURI(uri) {
        const [title] = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            'ol[data-slot="breadcrumb-list"] li:last-of-type',
        );
        return new Manga(
            this,
            uri.pathname.split('/').filter(Boolean).pop(),
            title.textContent.trim(),
        );
    }

    async _getMangas() {
        throw new Error(
            'This website does not provide a manga list, please copy and paste the URL containing the chapters directly from your browser into HakuNeko.',
        );
    }

    async _getChapters(manga) {
        const chapters = await this._fetchAPI('chapter/byMangaSlug', { slug: manga.id });
        return chapters.map(({ slug, number }) => ({ id: slug, title: `Bölüm ${number}` }));
    }

    async _getPages(chapter) {
        const [release] = await this._fetchAPI('release/byChapterSlug', {
            mangaSlug: chapter.manga.id,
            chapterSlug: chapter.id,
        });
        return release.pages.map(({ imageUrl }) => imageUrl);
    }

    async _fetchAPI(procedure, payload) {
        const request = new Request(new URL('/api/rpc/' + procedure, this.url), {
            ...this.requestOptions,
            method: 'POST',
            body: JSON.stringify({ json: payload }),
        });
        request.headers.set('content-type', 'application/json');
        const { json } = await this.fetchJSON(request);
        return json;
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Little Garden became Punk Records: the series are listed on /mangas, everything else comes from the GraphQL API on
 * api.punkrecordz.com, which also hosts the images. A series keeps its id of Little Garden ("/<slug>"), a chapter its
 * number.
 */
export default class LittleGarden extends Connector {
    constructor() {
        super();
        super.id = 'littlegarden';
        super.label = 'Little Garden';
        this.tags = ['manga', 'french', 'webtoon'];
        this.url = 'https://punkrecordz.com';
        this.cdn = 'https://api.punkrecordz.com/';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    // "/<slug>" (Little Garden) or "/mangas/<slug>" (a link of Punk Records)
    slugOf(id) {
        return id.split('/').filter(Boolean).pop();
    }

    async _getMangaFromURI(uri) {
        const slug = this.slugOf(uri.pathname);
        const query = 'query ($slug: String) { manga(where: { slug: $slug }) { name } }';
        const data = await this.fetchAPI(query, { slug });
        return new Manga(this, '/' + slug, data.manga.name.trim());
    }

    async _getMangas() {
        const request = new Request(new URL('/mangas', this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'ul li a[href*="/mangas/"]');
        const mangas = new Map();
        for (const anchor of data) {
            const slug = this.slugOf(new URL(anchor.getAttribute('href'), request.url).pathname);
            const title = anchor.querySelector('h4');
            if (slug && title) {
                mangas.set(slug, { id: '/' + slug, title: title.textContent.trim() });
            }
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        const query = `query ($slug: String, $skip: Int) {
            chapters(skip: $skip, limit: 100, where: { deleted: false, published: true, manga: { slug: $slug } },
                order: [{ field: "number", order: -1 }]) { number }
        }`;
        const chapters = [];
        for (let skip = 0, run = true; run; skip += 100) {
            const data = await this.fetchAPI(query, { slug: this.slugOf(manga.id), skip });
            chapters.push(
                ...data.chapters.map((chapter) => ({
                    id: chapter.number,
                    title: chapter.number.toString(),
                })),
            );
            run = data.chapters.length > 0;
        }
        return chapters;
    }

    async _getPages(chapter) {
        const query = `query ($slug: String, $number: Float) {
            chapter(where: { deleted: false, published: true, number: $number, manga: { slug: $slug } }) {
                pages { original }
            }
        }`;
        const data = await this.fetchAPI(query, {
            slug: this.slugOf(chapter.manga.id),
            number: parseFloat(chapter.id),
        });
        return data.chapter.pages.map(({ original }) =>
            original.startsWith('http')
                ? original
                : new URL(`images/webp/${original}.webp`, this.cdn).href,
        );
    }

    async fetchAPI(query, variables) {
        return this.fetchGraphQL(new URL('graphql', this.cdn), undefined, query, variables);
    }
}

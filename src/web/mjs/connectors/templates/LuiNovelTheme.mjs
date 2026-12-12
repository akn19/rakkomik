import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../../engine/Parallel.mjs';

/*
 * The WordPress theme `luinovel` of Lui Novel and Rue Novel: every series is a category (its slug is the first segment of
 * the addresses of its chapters, /<series>/<chapter>/), every chapter a post of it, read through the REST API of
 * WordPress. The categories Light Novel and Manga hold the pages to download the books, and others are the year or the
 * state of a series: they are no series. The text of a chapter is in the reader of its page.
 */

// the categories that are no series
const NO_SERIES = new Set([
    'light-novel',
    'manga',
    'ongoing',
    'complete',
    'completed',
    'tamat',
    'hiatus',
    'uncategorized',
]);

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * The text of a title of the REST API of WordPress, whose characters may be HTML entities (`&#8217;`, `&amp;`, ...).
 */
export function unescapeEntities(text) {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
        if (name[0] === '#') {
            const code =
                name[1] === 'x' || name[1] === 'X'
                    ? parseInt(name.slice(2), 16)
                    : parseInt(name.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
        }
        return ENTITIES[name.toLowerCase()] ?? entity;
    });
}

export default class LuiNovelTheme extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = ['novel', 'indonesian'];
        this.url = undefined;
        this.novelContentQuery = 'div.entry-content.reader-content';
        this.novelObstaclesQuery = 'div.ad-slot, ins.adsbygoogle, script, style';
    }

    async _api(path, params = []) {
        const uri = new URL('/wp-json/wp/v2' + path, this.url);
        params.forEach(([name, value]) => uri.searchParams.set(name, value));
        const response = await fetch(new Request(uri, this.requestOptions));
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        return {
            data: await response.json(),
            pages: parseInt(response.headers.get('x-wp-totalpages'), 10) || 1,
        };
    }

    // every page of a list of the REST API
    async _all(path, params) {
        const page = (number) => this._api(path, [...params, ['per_page', 100], ['page', number]]);
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.pages), page, {
            concurrency: 3,
            perSecond: 4,
        });
        return [first, ...rest].flatMap(({ data }) => data);
    }

    async _categoryOf(slug) {
        const { data } = await this._api('/categories', [
            ['slug', slug],
            ['_fields', 'id,name,slug'],
        ]);
        if (!data.length) {
            throw new Error(`The series "${slug}" was not found on ${this.label}!`);
        }
        return data[0];
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.split('/').filter(Boolean)[0];
        if (!slug || NO_SERIES.has(slug)) {
            throw new Error(`The link "${uri.href}" is no series of ${this.label}!`);
        }
        const category = await this._categoryOf(slug);
        return new Manga(this, `/${category.slug}/`, unescapeEntities(category.name).trim());
    }

    async _getMangas() {
        const categories = await this._all('/categories', [['_fields', 'id,name,slug,count']]);
        return categories
            .filter(
                (category) =>
                    category.count > 0 &&
                    !NO_SERIES.has(category.slug) &&
                    !/^\d{4}$/.test(category.slug),
            )
            .map((category) => ({
                id: `/${category.slug}/`,
                title: unescapeEntities(category.name).trim(),
            }));
    }

    async _getChapters(manga) {
        const category = await this._categoryOf(manga.id.split('/').filter(Boolean)[0]);
        const series = unescapeEntities(category.name).trim();
        const posts = await this._all('/posts', [
            ['categories', category.id],
            ['_fields', 'link,title'],
        ]);
        return (
            posts
                .map((post) => ({
                    path: new URL(post.link, this.url).pathname,
                    title: unescapeEntities(post.title.rendered).trim(),
                }))
                // the page to download the book of a series is in its category too, but at /light-novel/ or /manga/
                .filter(({ path }) => path.split('/').filter(Boolean)[0] === category.slug)
                .map(({ path, title }) => ({
                    id: path,
                    // "Magical Explorer Chapter 9 Volume 14": the chapter, without the series
                    title: title.startsWith(series)
                        ? title.slice(series.length).trim() || title
                        : title,
                }))
        );
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        return [
            await Engine.Request.fetchNovel(request, this.novelContentQuery, {
                obstacles: this.novelObstaclesQuery,
            }),
        ];
    }
}

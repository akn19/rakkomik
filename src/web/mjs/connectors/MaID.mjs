import WordPressMangastream from './templates/WordPressMangastream.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

// posts read at once to date the series, and how fast (the REST API of WordPress answers small pages quickly)
const DATING_BATCH = 4;

/*
 * MAID (www.maid.my.id) runs the WordPress theme ZManga: every chapter is a post, in the category of its series, whose
 * slug is the one of the address of the series (/manga/<slug>/). The date of the newest post of a category is the last
 * update of its series, which the list of mangas carries (to sort it by the last update).
 */
export default class MaID extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'maid';
        super.label = 'MAID';
        this.tags = ['manga', 'indonesian'];
        this.url = 'https://www.maid.my.id';
        this.path = '/manga-list/?list';
        this.querMangaTitleFromURI = 'div.series-title h2';
        this.queryMangas = 'div.mangalist-blc ul li.Manga a.series';
        this.queryChapters = 'div.series-chapter ul.series-chapterlist li div.flexch-infoz a';
        this.queryChaptersTitle = undefined;
        this.queryChaptersTitleBloat = 'span.date';
        this.queryPages = 'div.reader-area img[src]:not([src=""])';
    }

    async _rest(path, params) {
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

    /**
     * The date of the newest post of every category (series): the posts are read from the newest on, until every series
     * of the list has its date or there are no more posts.
     * @returns {Promise<Map<string, number>>} the time of the last update by the slug of a series
     */
    async _lastUpdates(slugs) {
        const page = (number) =>
            this._rest('/categories', [
                ['per_page', 100],
                ['page', number],
                ['_fields', 'id,slug'],
            ]);
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.pages), page, {
            concurrency: 3,
            perSecond: 4,
        });
        const slugOf = new Map(
            [first, ...rest]
                .flatMap(({ data }) => data)
                .map((category) => [category.id, category.slug]),
        );
        const wanted = new Set(slugs.filter((slug) => [...slugOf.values()].includes(slug)));
        const updates = new Map();
        const posts = (number) =>
            this._rest('/posts', [
                ['per_page', 100],
                ['page', number],
                ['_fields', 'date_gmt,categories'],
            ]);
        // the pages come in their order, the newest posts first: the first date of a series is its newest
        const date = ({ data }) => {
            for (const post of data) {
                for (const id of post.categories || []) {
                    const slug = slugOf.get(id);
                    if (wanted.has(slug) && !updates.has(slug)) {
                        updates.set(slug, Date.parse(post.date_gmt + 'Z'));
                    }
                }
            }
        };
        // the first page tells how many there are
        const newest = await posts(1);
        date(newest);
        for (
            let number = 2;
            number <= newest.pages && updates.size < wanted.size;
            number += DATING_BATCH
        ) {
            const batch = await inParallel(
                pagesFrom(number, Math.min(number + DATING_BATCH - 1, newest.pages)),
                posts,
                { concurrency: DATING_BATCH, perSecond: DATING_BATCH },
            );
            batch.forEach(date);
        }
        return updates;
    }

    async _getMangas() {
        const mangas = await super._getMangas();
        const slugOf = (manga) => manga.id.split('/').filter(Boolean)[1];
        try {
            const updates = await this._lastUpdates(mangas.map(slugOf).filter(Boolean));
            for (const manga of mangas) {
                const updated = updates.get(slugOf(manga));
                if (Number.isFinite(updated)) {
                    manga.updated = updated;
                }
            }
        } catch (error) {
            // the list without its dates rather than no list
            console.warn(`${this.label}: the dates of the series could not be read`, error);
        }
        return mangas;
    }
}

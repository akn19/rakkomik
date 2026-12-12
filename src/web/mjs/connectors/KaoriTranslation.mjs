import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Kaori TL (kaoritranslation.blogspot.com), a Blogger blog of translated novels: every series is a label, every chapter a
 * post of it. The feeds of the blog hand out a few posts at a time whatever is asked, so a label is read page by page. The
 * text of a chapter is the body of its post.
 */
export default class KaoriTranslation extends Connector {
    constructor() {
        super();
        super.id = 'kaoritranslation';
        super.label = 'Kaori TL';
        this.tags = ['novel', 'indonesian', 'english'];
        this.url = 'https://kaoritranslation.blogspot.com';
        this.novelContentQuery = 'div.post-body';
        this.novelObstaclesQuery = 'script, style, ins.adsbygoogle';
    }

    async _feed(path, params = []) {
        const uri = new URL(path, this.url);
        [['alt', 'json'], ...params].forEach(([name, value]) => uri.searchParams.set(name, value));
        const { feed } = await this.fetchJSON(new Request(uri, this.requestOptions), 2);
        return feed;
    }

    _labelOf(manga) {
        return decodeURIComponent(manga.id.split('/').filter(Boolean).pop());
    }

    async _getMangaFromURI(uri) {
        const match = uri.pathname.match(/^\/search\/label\/([^/]+)/);
        if (!match) {
            throw new Error(
                `Copy the link of the label of a series of ${this.label} (/search/label/...)!`,
            );
        }
        const label = decodeURIComponent(match[1]);
        return new Manga(this, `/search/label/${encodeURIComponent(label)}`, label);
    }

    async _getMangas() {
        // the labels of the blog: the series
        const feed = await this._feed('/feeds/posts/summary', [['max-results', 1]]);
        return (feed.category || []).map(({ term }) => ({
            id: `/search/label/${encodeURIComponent(term)}`,
            title: term.trim(),
        }));
    }

    async _getChapters(manga) {
        const label = this._labelOf(manga);
        const chapters = [];
        for (let start = 1; ;) {
            const feed = await this._feed(`/feeds/posts/summary/-/${encodeURIComponent(label)}`, [
                ['start-index', start],
                ['max-results', 150],
            ]);
            const entries = feed.entry || [];
            for (const entry of entries) {
                const link = entry.link.find((candidate) => candidate.rel === 'alternate');
                if (link) {
                    chapters.push({
                        id: new URL(link.href).pathname,
                        title: entry.title.$t.trim(),
                    });
                }
            }
            if (entries.length === 0) {
                return chapters;
            }
            start += entries.length;
        }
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

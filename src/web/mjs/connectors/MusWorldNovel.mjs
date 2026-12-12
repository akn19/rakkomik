import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Mus World Novel (musworldnovel.wordpress.com), a blog of WordPress.com that translates Kage no Jitsuryokusha ni
 * Naritakute!: every series (the light novel, the web novel, Apocrypha) has a post that lists its chapters, and the
 * buttons of the home page lead to them (the ones of the manga hold images and are left out). The text of a chapter is the
 * content of its post.
 */

// a post of the blog: /<year>/<month>/<day>/<slug>/
const POST = /^\/\d{4}\/\d{2}\/\d{2}\/[^/]+\/?$/;

export default class MusWorldNovel extends Connector {
    constructor() {
        super();
        super.id = 'musworldnovel';
        super.label = 'Mus World Novel';
        this.tags = ['novel', 'indonesian'];
        this.url = 'https://musworldnovel.wordpress.com';
        this.novelContentQuery = 'div.entry-content';
        this.novelObstaclesQuery =
            'div.sharedaddy, div#jp-relatedposts, div.wpcnt, div.wordads-ad-wrapper, script, style';
    }

    _isPost(link) {
        const uri = new URL(link, this.url);
        return uri.origin === this.url && POST.test(uri.pathname);
    }

    async _titleOf(path) {
        const [title] = await this.fetchDOM(
            new Request(new URL(path, this.url), this.requestOptions),
            'h1.entry-title',
        );
        return title ? title.textContent.trim() : path;
    }

    async _getMangaFromURI(uri) {
        if (!this._isPost(uri.href)) {
            throw new Error(`Copy the link of the post of a series of ${this.label}!`);
        }
        return new Manga(this, uri.pathname, await this._titleOf(uri.pathname));
    }

    async _getMangas() {
        const links = await this.fetchDOM(
            new Request(this.url + '/', this.requestOptions),
            'a.wp-block-button__link, nav a, .menu a',
        );
        const seen = new Set();
        const series = links
            .filter((link) => this._isPost(link.href) && !/manga/i.test(link.textContent))
            .map((link) => new URL(link.href, this.url).pathname)
            .filter((path) => !seen.has(path) && seen.add(path));
        return Promise.all(
            series.map(async (path) => ({ id: path, title: await this._titleOf(path) })),
        );
    }

    async _getChapters(manga) {
        const links = await this.fetchDOM(
            new Request(new URL(manga.id, this.url), this.requestOptions),
            'div.entry-content a',
        );
        const seen = new Set([manga.id]);
        return (
            links
                .filter((link) => this._isPost(link.href))
                .map((link) => ({
                    id: new URL(link.href, this.url).pathname,
                    title: link.textContent.replace(/\s+/g, ' ').trim(),
                }))
                .filter((chapter) => chapter.title && !seen.has(chapter.id) && seen.add(chapter.id))
                // the newest first
                .reverse()
        );
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const read = () =>
            Engine.Request.fetchNovel(request, this.novelContentQuery, {
                obstacles: this.novelObstaclesQuery,
            });
        try {
            return [await read()];
        } catch (error) {
            // the first visit of the blog loads its page again (to set a cookie), which takes the window away from the
            // script: the second visit stays
            if (
                !/WebFrame was removed|frame was destroyed/i.test(
                    String(error && (error.message || error)),
                )
            ) {
                throw error;
            }
            return [await read()];
        }
    }
}

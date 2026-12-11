import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
// ReYume (www.re-yume.my.id): a Blogger blog with the theme ZeistManga, as the ReYume extension of Keiyoushi reads it (src/id/inazumanga
// of keiyoushi/extensions-source, 2026-12): the series and the chapters from the feeds of their labels, the pages from the raw
// content of a chapter (textarea#zeist-raw-data).
export default class Reyume extends Connector {
    constructor() {
        super();
        super.id = 'reyume';
        super.label = 'ReYume';
        this.tags = ['manga', 'scanlation', 'indonesian'];
        this.url = 'https://www.re-yume.my.id';
    }

    async _getMangas() {
        return (await this._feedOf('Series')).map((manga) => {
            const goodLink = manga.link.find((link) => link.rel === 'alternate');
            return {
                id: this.getRootRelativeOrAbsoluteLink(goodLink.href, this.url),
                title: goodLink.title.trim(),
            };
        });
    }

    /**
     * The entries of the feed of a label of the blog, 500 at a time (the most that Blogger hands out at once).
     */
    async _feedOf(label) {
        const entries = [];
        for (let start = 1; ; start += 500) {
            const uri = new URL(`/feeds/posts/default/-/${encodeURIComponent(label)}`, this.url);
            uri.searchParams.set('orderby', 'published');
            uri.searchParams.set('alt', 'json');
            uri.searchParams.set('start-index', start);
            uri.searchParams.set('max-results', 500);
            const { feed } = await this.fetchJSON(new Request(uri, this.requestOptions));
            const page = feed.entry || [];
            entries.push(...page);
            if (page.length < 500) {
                return entries;
            }
        }
    }

    async _getChapters(manga) {
        // the label of the chapters is the one that the page of the series checks: clwd.run('<label>') (ZeistManga)
        const response = await fetch(new Request(new URL(manga.id, this.url), this.requestOptions));
        const html = await response.text();
        const found = html.match(/clwd\.run\(\s*(['"])((?:\\.|(?!\1).)+)\1\s*\)/);
        const label = found ? found[2].replace(/\\(.)/g, '$1') : manga.title;
        return (await this._feedOf(label))
            .map((entry) => {
                const goodLink = entry.link.find((link) => link.rel === 'alternate');
                return {
                    id: this.getRootRelativeOrAbsoluteLink(goodLink.href, this.url),
                    title: goodLink.title.replace(manga.title, '').trim(),
                };
            })
            .filter((chapter) => chapter.id != manga.id);
    }

    async _getPages(chapter) {
        // the reader is built from the raw content of the post, which the page keeps in a textarea (Keiyoushi: ReYume)
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const [raw] = await this.fetchDOM(request, 'textarea#zeist-raw-data');
        if (!raw) {
            throw new Error(`The chapter "${chapter.title}" holds no pages!`);
        }
        const content = this.createDOM(raw.value || raw.textContent);
        // the images of the content are `source` elements for a connector (see Connector.createDOM)
        return [...content.querySelectorAll('.separator source, .separator img')]
            .map((image) => image.getAttribute('src') || image.dataset.src)
            .filter(Boolean)
            .map((link) => this.getAbsolutePath(link, request.url));
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const title = (await this.fetchDOM(request, 'h1[itemprop="name"]'))[0].textContent.trim();
        return new Manga(this, uri.pathname, title);
    }
}

import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../../engine/Parallel.mjs';

/*
 * The WordPress theme "Natsu ID" (Dzul Qurnain), as the NatsuId multisrc of Keiyoushi reads it (lib-multisrc/natsuid of
 * keiyoushi/extensions-source, 2026-12): the mangas from the REST API of WordPress (`/wp-json/wp/v2/manga`), the chapters
 * of a manga from `admin-ajax.php?action=chapter_list`, the pages from `section[data-image-data]` of a chapter. The website
 * changes its domain, so the address is a setting.
 */

const MANGAS_PER_PAGE = 100;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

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

export default class NatsuId extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = [];
        this.config = {
            url: {
                label: 'URL',
                description: `This website changes its domain regularly.\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: undefined,
            },
        };
        // the page of the list of chapters that is asked for (Keiyoushi asks for a high one, which holds the hidden chapters)
        this.chapterListPage = 1;
        // requests of the REST API at the same time, and per second
        this.concurrency = 3;
        this.perSecond = 4;
    }

    get url() {
        // an origin, without a slash at the end: canHandleURI compares it with the origin of a link
        return this.config && this.config.url.value
            ? this.config.url.value.trim().replace(/\/+$/, '')
            : undefined;
    }

    set url(value) {
        if (this.config && value) {
            this.config.url.value = value;
            Engine.Settings.save();
        }
    }

    _slugOf(path) {
        return new URL(path, this.url).pathname.split('/').filter(Boolean)[1];
    }

    async _getMangaFromURI(uri) {
        const slug = this._slugOf(uri.pathname);
        const [manga] = await this._mangasOf([['slug[]', slug]]);
        if (!manga) {
            throw new Error(`The manga "${slug}" was not found on ${this.label}!`);
        }
        return new Manga(this, manga.id, manga.title);
    }

    /**
     * Mangas of the REST API of WordPress (novels left out), with the date of their last change.
     */
    async _mangasOf(params) {
        const uri = new URL('/wp-json/wp/v2/manga', this.url);
        params.forEach(([name, value]) => uri.searchParams.append(name, value));
        uri.searchParams.set('_fields', 'id,slug,title,link,modified_gmt');
        const request = new Request(uri, this.requestOptions);
        const response = await fetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const pages = parseInt(response.headers.get('x-wp-totalpages'), 10) || 1;
        const mangas = (await response.json()).map((manga) => ({
            id: new URL(manga.link, this.url).pathname,
            title: unescapeEntities(manga.title.rendered).trim(),
            updated: manga.modified_gmt ? Date.parse(manga.modified_gmt + 'Z') : undefined,
        }));
        mangas.pages = pages;
        return mangas;
    }

    async _getMangas() {
        const page = (number) =>
            this._mangasOf([
                ['per_page', MANGAS_PER_PAGE],
                ['page', number],
            ]);
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.pages), page, {
            concurrency: this.concurrency,
            perSecond: this.perSecond,
        });
        return [first, ...rest].flat();
    }

    // the id of WordPress of a manga, which the list of chapters asks for
    async _postIdOf(manga) {
        const uri = new URL('/wp-json/wp/v2/manga', this.url);
        uri.searchParams.append('slug[]', this._slugOf(manga.id));
        uri.searchParams.set('_fields', 'id');
        const [post] = await this.fetchJSON(new Request(uri, this.requestOptions));
        if (!post) {
            throw new Error(`The manga "${manga.title}" was not found on ${this.label}!`);
        }
        return post.id;
    }

    async _getChapters(manga) {
        const uri = new URL('/wp-admin/admin-ajax.php', this.url);
        uri.searchParams.set('manga_id', await this._postIdOf(manga));
        uri.searchParams.set('page', this.chapterListPage);
        uri.searchParams.set('action', 'chapter_list');
        const anchors = await this.fetchDOM(new Request(uri, this.requestOptions), 'a');
        return anchors
            .filter((anchor) => anchor.querySelector('time') && anchor.querySelector('span'))
            .map((anchor) => {
                // the text of the span itself, without the badges inside of it
                const name = [...anchor.querySelector('span').childNodes]
                    .filter((node) => node.nodeType === 3)
                    .map((node) => node.textContent)
                    .join('')
                    .replace(/\s+/g, ' ')
                    .trim();
                return {
                    id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                    title: name,
                };
            });
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        // the images of a page are `source` elements for a connector (see Connector.createDOM)
        const images = await this.fetchDOM(request, 'section[data-image-data] source');
        return images
            .map((image) => image.getAttribute('src') || image.dataset.src)
            .filter(Boolean)
            .map((link) => this.getAbsolutePath(link, request.url));
    }
}

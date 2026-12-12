import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// Asura Scans (asurascans.com), as the extension of Keiyoushi (en/asurascans) reads it: the list comes from the API of the
// website, a manga and a chapter are Astro pages whose components get their data as props (`astro-island[props]`). The
// address of a manga ends with a random part (`-1a2b3c4d`) that changes: an id keeps the stable slug, which the website
// leads to the current address. Premium chapters need an account and are left out.
const API = 'https://api.asurascans.com/api/';
// the series in a page of the list (keiyoushi: PER_PAGE_LIMIT), and the time between two pages (rateLimit(2, 2.seconds))
const PER_PAGE = 20;
const PACE = 1000;

export default class AsuraScans extends Connector {
    constructor() {
        super();
        super.id = 'asurascans';
        super.label = 'Asura Scans';
        this.tags = ['webtoon', 'english'];
        this.config = {
            url: {
                label: 'URL',
                description: `This website change domains regularly.\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: 'https://asurascans.com',
            },
        };
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    get url() {
        return this.config.url.value;
    }

    set url(value) {
        if (this.config && value) {
            this.config.url.value = value;
            Engine.Settings.save();
        }
    }

    canHandleURI(uri) {
        return /^(www\.)?asurascans\.com$/.test(uri.hostname) || super.canHandleURI(uri);
    }

    async _getMangas() {
        const mangas = [];
        for (let offset = 0, more = true; more; offset += PER_PAGE) {
            const uri = new URL('series', API);
            uri.searchParams.set('offset', offset);
            uri.searchParams.set('limit', PER_PAGE);
            const { data, meta } = await this.fetchJSON(new Request(uri, this.requestOptions));
            const page = (data || []).map((series) => ({
                id: '/comics/' + series.slug,
                title: series.title.trim(),
            }));
            mangas.push(...page);
            more = Boolean(meta && meta.has_more) && page.length > 0;
            if (more) {
                await this.wait(PACE);
            }
        }
        return mangas;
    }

    async _getMangaFromURI(uri) {
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        const { seriesSlug } = this._astroProps(dom, 'publicUrl', 'seriesSlug') || {};
        const details = this._astroProps(dom, 'title', 'description');
        const heading = dom.querySelector('article h1');
        const title = details ? details.title : heading && heading.textContent;
        const slug = seriesSlug || uri.pathname.split('/').filter(Boolean)[1];
        return new Manga(this, '/comics/' + slug, title.trim());
    }

    async _getChapters(manga) {
        const uri = this._mangaURL(manga.id);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        const { chapters } = this._astroProps(dom, 'chapters') || {};
        const slug = uri.pathname.split('/').filter(Boolean).pop();
        return (chapters || [])
            .filter((chapter) => !this._isLocked(chapter))
            .map((chapter) => ({
                id: `/comics/${chapter.series_slug || slug}/chapter/${chapter.number}`,
                title: ['Chapter', chapter.number, chapter.title ? '- ' + chapter.title : '']
                    .join(' ')
                    .trim(),
            }));
    }

    async _getPages(chapter) {
        const dom = await this.fetchDOM(
            new Request(new URL(chapter.id, this.url), this.requestOptions),
        );
        const { pages } = this._astroProps(dom, 'pages') || {};
        if (!pages || pages.length === 0) {
            throw new Error('This chapter is premium: it needs an account of Asura Scans.');
        }
        // a page in tiles in a shuffled order is put back in place (see _handleConnectorURI)
        return pages.map((page) =>
            page.tiles && page.tiles.length
                ? this.createConnectorURI({
                      url: page.url,
                      tiles: page.tiles,
                      columns: page.tile_cols || 4,
                      rows: page.tile_rows || 5,
                  })
                : page.url,
        );
    }

    /**
     * A page whose tiles are in a shuffled order: the tile at the position `index` of the image goes to the position
     * `tiles[index]` (keiyoushi: scrambledImageInterceptor).
     */
    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        const response = await fetch(request);
        const bitmap = await createImageBitmap(await response.blob());
        const width = Math.floor(bitmap.width / payload.columns);
        const height = Math.floor(bitmap.height / payload.rows);
        const canvas = document.createElement('canvas');
        canvas.width = width * payload.columns;
        canvas.height = height * payload.rows;
        const context = canvas.getContext('2d');
        payload.tiles.forEach((target, index) => {
            const sx = (index % payload.columns) * width;
            const sy = Math.floor(index / payload.columns) * height;
            const dx = (target % payload.columns) * width;
            const dy = Math.floor(target / payload.columns) * height;
            context.drawImage(bitmap, sx, sy, width, height, dx, dy, width, height);
        });
        const blob = await new Promise((resolve) =>
            canvas.toBlob(
                resolve,
                Engine.Settings.recompressionFormat.value,
                parseFloat(Engine.Settings.recompressionQuality.value) / 100,
            ),
        );
        return this._blobToBuffer(blob);
    }

    // the page of a manga; an id of the former website (`/manga/1234-slug/`) becomes its slug (keiyoushi: getMangaSlug)
    _mangaURL(id) {
        const former = id.match(/^\/manga\/(?:\d+-)?([^/]+)\/?$/);
        return new URL(former ? '/comics/' + former[1] : id, this.url);
    }

    // a chapter of the members (premium), or one in early access
    _isLocked(chapter) {
        if (chapter.is_premium || chapter.is_locked) {
            return true;
        }
        const until = Date.parse(chapter.early_access_until);
        return Number.isFinite(until) && until > Date.now();
    }

    /**
     * The props of the first Astro component of the page whose props name all the given keys, without the types that
     * Astro gives every value (`[0, value]`, `[1, [...]]`, as keiyoushi: extractAstroProp).
     */
    _astroProps(dom, ...keys) {
        const selector = keys.map((key) => `[props*="${key}"]`).join('');
        const element = dom.querySelector(selector);
        return element ? unwrapAstro(JSON.parse(element.getAttribute('props'))) : undefined;
    }
}

function unwrapAstro(value) {
    if (Array.isArray(value)) {
        if (value.length === 0 || (value.length === 1 && Number.isInteger(value[0]))) {
            return null;
        }
        if (value.length === 2 && Number.isInteger(value[0])) {
            return unwrapAstro(value[1]);
        }
        return value.map(unwrapAstro);
    }
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value).map(([key, entry]) => [key, unwrapAstro(entry)]),
        );
    }
    return value;
}

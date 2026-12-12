import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import { bytesToBase64, utf8ToBytes } from '../../engine/Crypto.mjs';

// the series of a list (a serial group, or a genre) in the GraphQL API of the websites
const SERIES_LIST = `
    fragment SeriesListItem on Series {
        databaseId
        title
        firstEpisode {
            permalink
        }
        firstVolume {
            permalink
        }
    }
    fragment SeriesList on Node {
        ... on SerialGroup {
            series {
                edges {
                    node {
                        ...SeriesListItem
                    }
                }
            }
        }
        ... on Genre {
            series {
                edges {
                    node {
                        ...SeriesListItem
                    }
                }
            }
        }
    }
`;

/*
 * CoreView: the websites on the GigaViewer of Hatena (the theme gigaviewer of the extensions of Keiyoushi). A series is
 * known by the address of one of its episodes. The list comes from the GraphQL API of the website when a connector names
 * the lists of the website (`this.seriesListIds`), otherwise from the pages `this.path`. The chapters come from the API
 * of the reader, the pages from the JSON of the reader, and the images of the reader "baku" are scrambled.
 */
export default class CoreView extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = [];
        this.url = undefined;
        this.requestOptions.headers.set(
            'x-user-agent',
            'Mozilla/5.0 (iPod; CPU iPhone OS 14_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/87.0.4280.163 Mobile/15E148 Safari/604.1',
        );
        // The URL pathes to parse
        this.path = ['/series', '/series/oneshot', '/series/finished'];
        // The query to select *all* required data for *one* manga
        this.queryManga = 'article.series-list-wrapper ul.series-list > li.series-list-item > a';
        // Optional query to pinpoint the URI inside of this.queryManga . Most sites don't need this
        this.queryMangaURI = undefined;
        // The query to retrieve the single manga title from inside of this.queryManga
        this.queryMangaTitle = 'h2.series-list-title';

        this.queryMangaTitleFromURI = '.series-header-title';

        this.queryChaptersAtomFeed = 'head link[type*="atom+xml"]';
        this.queryChapters = 'feed entry';

        this.queryPages = 'source.page-image[data-src]';
        this.queryEpisodeJSON = '#episode-json';

        /*
         * The lists of the website in its GraphQL API (the database ids of serial groups, or 'Genre:<id>'), as the extension
         * of Keiyoushi names them: the database id of a group is in the answer of
         * `{ series(databaseId: "<data-giga_series of an episode>") { serialGroups { databaseId name } } }`.
         * Empty: the list comes from the pages `this.path`.
         */
        this.seriesListIds = [];
    }

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, this.queryMangaTitleFromURI);
        let id = uri.pathname;
        let title = data[0].textContent.trim();
        return new Manga(this, id, title);
    }

    async _getMangas() {
        if (this.seriesListIds.length > 0) {
            return this._getMangasFromAPI(this.seriesListIds);
        }
        let mangaList = [];
        for (let page of this.path) {
            let mangas = await this._getMangasFromPage(page);
            mangaList.push(...mangas);
        }
        return mangaList;
    }

    /**
     * The series of the given lists of the GraphQL API, each known by the address of its first episode (or volume).
     * @param {string[]} ids the database ids of serial groups, or 'Genre:<id>'
     */
    async _getMangasFromAPI(ids) {
        const variables = {};
        ids.forEach((id, index) => {
            variables['id' + index] = bytesToBase64(
                utf8ToBytes(id.includes(':') ? id : 'SerialGroup:' + id),
            );
        });
        const names = Object.keys(variables);
        const query =
            `query(${names.map((name) => `$${name}: ID!`).join(', ')}) { ` +
            names.map((name) => `${name}: node(id: $${name}) { ...SeriesList }`).join(' ') +
            ` }\n${SERIES_LIST}`;
        const data = await this.fetchGraphQL(
            new URL('/graphql', this.url).href,
            undefined,
            query,
            variables,
        );
        const mangas = new Map();
        for (const list of Object.values(data)) {
            for (const { node } of (list && list.series && list.series.edges) || []) {
                const first = node.firstEpisode || node.firstVolume;
                if (first && !mangas.has(node.databaseId)) {
                    mangas.set(node.databaseId, {
                        id: new URL(first.permalink).pathname,
                        title: node.title.trim(),
                    });
                }
            }
        }
        return [...mangas.values()];
    }

    async _getMangasFromPage(page) {
        let request = new Request(this.url + page, this.requestOptions);
        let data = await this.fetchDOM(request, this.queryManga);
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(
                    this.queryMangaURI ? element.querySelector(this.queryMangaURI) : element,
                    request.url,
                ),
                title: this.queryMangaTitle
                    ? element.querySelector(this.queryMangaTitle).textContent.trim()
                    : element.textContent.trim(),
            };
        });
    }

    async _insertEndpoint(uri, element) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchJSON(request);
        try {
            let content = data.html;
            content = content.replace(/<img/g, '<source');
            content = content.replace(/<\/img/g, '</source');
            element.innerHTML = content;
        } catch {
            return Promise.resolve();
        }
    }

    /**
     * The chapters from the API of the reader (as Keiyoushi and HaruNeko ask for them): the episodes and the volumes of the
     * series of the episode `manga.id`, part after part. Without the id of the series on the page, the Atom feed of the page.
     */
    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const dom = await this.fetchDOM(request);
        const valve = dom.querySelector('script.js-valve[data-giga_series]');
        const pagination = dom.querySelector('.js-readable-products-pagination[data-aggregate-id]');
        const seriesId = valve
            ? valve.getAttribute('data-giga_series')
            : pagination && pagination.dataset.aggregateId;
        if (seriesId) {
            const chapters = [];
            for (const type of ['episode', 'volume']) {
                chapters.push(...(await this._getChaptersOfType(manga, seriesId, type)));
            }
            if (chapters.length > 0) {
                return chapters;
            }
        }
        return this._getChaptersFromFeed(manga, dom);
    }

    async _getChaptersOfType(manga, seriesId, type) {
        const chapters = [];
        const known = new Set();
        for (let run = true; run;) {
            const uri = new URL('/api/viewer/pagination_readable_products', this.url);
            uri.searchParams.set('type', type);
            uri.searchParams.set('aggregate_id', seriesId);
            uri.searchParams.set('sort_order', 'desc');
            uri.searchParams.set('offset', chapters.length);
            const data = await this.fetchJSON(new Request(uri, this.requestOptions));
            // a part without a new chapter is the end (also when the API would not follow the offset)
            const products = (Array.isArray(data) ? data : []).filter(
                (product) => !known.has(product.readable_product_id || product.viewer_uri),
            );
            products.forEach((product) =>
                known.add(product.readable_product_id || product.viewer_uri),
            );
            chapters.push(
                ...products.map((product) => {
                    const title = product.title.replace(manga.title, '').trim() || product.title;
                    const info = product.purchase_info || {};
                    // a chapter that has to be bought or rented, or that is not offered at all
                    const locked = info.can_read === false || info.unavailable === true;
                    return {
                        id: new URL(product.viewer_uri, this.url).pathname,
                        title: locked ? '🔒 ' + title : title,
                    };
                }),
            );
            run = products.length > 0;
        }
        return chapters;
    }

    async _getChaptersFromFeed(manga, dom) {
        let data = [...dom.querySelectorAll(this.queryChaptersAtomFeed)];
        if (data.length === 0) {
            return [];
        }
        let uri = new URL(data[0].getAttribute('href'), this.url);
        uri.searchParams.set('free_only', 0); // 0: include non-free, 1: exclude non-free
        data = await this.fetchDOM(new Request(uri, this.requestOptions), this.queryChapters);
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element.querySelector('link'), this.url),
                title:
                    element.querySelector('title').textContent.replace(manga.title, '').trim() ||
                    manga.title,
                language: '',
            };
        });
    }

    async _getPages(chapter) {
        let request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        let dataElement = await this.fetchDOM(request, this.queryEpisodeJSON);
        let data = JSON.parse(dataElement[0].dataset.value);
        // the reader has no pages for a chapter that has to be bought or rented
        const structure = data.readableProduct.pageStructure;
        if (!structure || !structure.pages || structure.pages.length === 0) {
            throw new Error(`The chapter '${chapter.title}' is neither public, nor purchased!`);
        }
        // the images are asked for as the reader asks for them, with the website as Referer
        this.requestOptions.headers.set('x-referer', this.url + '/');
        return structure.pages
            .filter((page) => page.type === 'main')
            .map((page) => {
                // NOTE: 'usagi' is not scrambled
                if (data.readableProduct.pageStructure.choJuGiga === 'baku') {
                    return this.createConnectorURI(page.src);
                } else {
                    return this.getAbsolutePath(page.src, request.url);
                }
            });
    }

    async _handleConnectorURI(payload) {
        let request = new Request(payload, this.requestOptions);
        let response = await fetch(request);
        let data = await response.blob();
        data = await this._descrambleImage(data);
        return this._blobToBuffer(data);
    }

    /**
     ***************************
     *** COREVIEW CODE BEGIN ***
     ***************************
     */

    async _descrambleImage(blob) {
        let bitmap = await createImageBitmap(blob);
        return new Promise((resolve) => {
            let canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            var ctx = canvas.getContext('2d');

            let width = canvas.width;
            let height = canvas.height;
            let DIVIDE_NUM = 4;
            let MULTIPLE = 8;
            let cell_width = Math.floor(width / (DIVIDE_NUM * MULTIPLE)) * MULTIPLE;
            let cell_height = Math.floor(height / (DIVIDE_NUM * MULTIPLE)) * MULTIPLE;
            //view.drawImage(0, 0, width, height, 0, 0);
            ctx.drawImage(bitmap, 0, 0, width, height, 0, 0, width, height);
            for (let e = 0; e < DIVIDE_NUM * DIVIDE_NUM; e++) {
                let t = Math.floor(e / DIVIDE_NUM) * cell_height;
                let n = (e % DIVIDE_NUM) * cell_width;
                let r = Math.floor(e / DIVIDE_NUM);
                let i = (e % DIVIDE_NUM) * DIVIDE_NUM + r;
                let o = (i % DIVIDE_NUM) * cell_width;
                let s = Math.floor(i / DIVIDE_NUM) * cell_height;
                //view.drawImage(n, t, cell_width, cell_height, o, s);
                ctx.drawImage(bitmap, n, t, cell_width, cell_height, o, s, cell_width, cell_height);
            }

            canvas.toBlob(
                (data) => {
                    resolve(data);
                },
                Engine.Settings.recompressionFormat.value,
                parseFloat(Engine.Settings.recompressionQuality.value) / 100,
            );
        });
    }

    /**
     *************************
     *** COREVIEW CODE END ***
     *************************
     */
}

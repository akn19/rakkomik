import CoreView from './templates/CoreView.mjs';

/**
 * 一迅プラス moved to 一迅コミ (ichicomi.com), a website of GigaViewer (CoreView): the series come from the GraphQL API of
 * the website and the chapters from its viewer API, as the GigaViewer multisrc of Keiyoushi reads them.
 */
export default class IchijinPlus extends CoreView {
    constructor() {
        super();
        super.id = 'ichijin-plus';
        super.label = '一迅プラス (Ichijin Plus)';
        this.tags = ['manga', 'webtoon', 'japanese'];
        this.url = 'https://ichicomi.com';
        this.apiURL = this.url + '/graphql';
        // the serial groups (database ids) of the website that hold all of its series
        this.seriesListIds = ['2550912965889047616'];
    }

    async _getMangas() {
        const variables = {};
        this.seriesListIds.forEach((id, index) => {
            variables['id' + index] = btoa('SerialGroup:' + id);
        });
        const keys = Object.keys(variables);
        const query = `
            query SeriesList(${keys.map((key) => `$${key}: ID!`).join(', ')}) {
                ${keys.map((key) => `${key}: node(id: $${key}) { ...SeriesList }`).join('\n')}
            }
            fragment SeriesList on Node {
                ... on SerialGroup {
                    series {
                        edges {
                            node {
                                databaseId
                                title
                                firstEpisode { permalink }
                                firstVolume { permalink }
                            }
                        }
                    }
                }
            }
        `;
        const data = await this.fetchGraphQL(new URL(this.apiURL), 'SeriesList', query, variables);
        const mangas = new Map();
        for (const key of keys) {
            for (const { node } of (data[key] && data[key].series.edges) || []) {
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

    async _getChapters(manga) {
        const [valve] = await this.fetchDOM(
            new Request(new URL(manga.id, this.url), this.requestOptions),
            'script.js-valve',
        );
        const series = valve.getAttribute('data-giga_series');
        const chapters = [];
        for (const type of ['episode', 'volume']) {
            const seen = new Set();
            for (let run = true; run;) {
                const uri = new URL('/api/viewer/pagination_readable_products', this.url);
                uri.searchParams.set('type', type);
                uri.searchParams.set('aggregate_id', series);
                uri.searchParams.set('sort_order', 'desc');
                uri.searchParams.set('offset', seen.size);
                const products = await this.fetchJSON(new Request(uri, this.requestOptions));
                const fresh = products.filter(
                    (product) =>
                        !seen.has(product.readable_product_id) &&
                        seen.add(product.readable_product_id),
                );
                chapters.push(
                    ...fresh.map((product) => ({
                        id: new URL(product.viewer_uri).pathname,
                        title: (type === 'volume' ? '(Volume) ' : '') + product.title.trim(),
                    })),
                );
                run = fresh.length > 0;
            }
        }
        return chapters;
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// the API gives at most this many series in a page, a shorter page is the last one (its page counts are wrong)
const pageSize = 20;

export default class UzayManga extends Connector {
    constructor() {
        super();
        super.id = 'uzaymanga';
        super.label = 'Uzay Manga';
        this.tags = ['webtoon', 'turkish', 'scanlation'];
        this.url = 'https://uzaymanga.com';
        // the images are not on the website, but on a CDN
        this.cdnUrl = 'https://cdn-u.efsanelerden.men';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.split('/').filter(Boolean)[1];
        const id = '/manga/' + slug;
        const { data, root } = await this._fetchSvelteData(id);
        return new Manga(this, id, this._get(data, this._get(data, root, 'series'), 'name'));
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            if (page > 1) {
                // the website allows about three requests a second
                await this.wait(350);
            }
            const mangas = await this._getMangasFromPage(page);
            mangaList.push(...mangas);
            run = mangas.length >= pageSize;
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        const { data, root } = await this._fetchSvelteData('/manga', { page, sort: 'name' });
        return (this._get(data, root, 'series') || []).map((index) => {
            const series = data[index];
            return {
                id: '/manga/' + this._get(data, series, 'slug'),
                title: this._get(data, series, 'name'),
            };
        });
    }

    async _getChapters(manga) {
        const { data, root } = await this._fetchSvelteData(manga.id);
        const series = this._get(data, root, 'series');
        const slug = this._get(data, series, 'slug');
        return (this._get(data, series, 'SeriesEpisode') || []).map((index) => {
            const episode = data[index];
            const name = this._get(data, episode, 'name');
            const order = this._get(data, episode, 'order');
            const number = order !== undefined && order !== null ? String(order) : '';
            let title = number ? 'Bölüm ' + number : '';
            if (name && String(name) !== number) {
                title += (title ? ' - ' : '') + name;
            }
            return {
                id: `/manga/${slug}/${this._get(data, episode, 'slug')}`,
                title: title || 'Bölüm',
            };
        });
    }

    async _getPages(chapter) {
        const { data, root } = await this._fetchSvelteData(chapter.id);
        const episode = this._get(data, root, 'episode');
        return (this._get(data, episode, 'images') || [])
            .map((index) => data[index])
            .filter((path) => typeof path === 'string')
            .map((path) => {
                if (/^https?:/.test(path)) {
                    return path;
                }
                return this.cdnUrl + '/' + path.replace(/^\/+/, '');
            });
    }

    /**
     * The data of a page of the SvelteKit website: the flat array of its last data node (devalue), where the values of
     * an object or an array are the indices of other entries, and the root object at index 0.
     */
    async _fetchSvelteData(path, parameters) {
        const uri = new URL(path.replace(/\/+$/, '') + '/__data.json', this.url);
        for (const [key, value] of Object.entries(parameters || {})) {
            uri.searchParams.set(key, value);
        }
        uri.searchParams.set('x-sveltekit-invalidated', '001');
        const request = new Request(uri, this.requestOptions);
        request.headers.set('accept', 'application/json');
        const json = await this.fetchJSON(request);
        const node = (json.nodes || []).filter((node) => node && node.type === 'data').pop();
        if (!node || !node.data) {
            throw new Error(`No data was found at "${uri.href}"!`);
        }
        return { data: node.data, root: node.data[0] };
    }

    /**
     * The value of the property of an object of the flat data, resolved from its index.
     */
    _get(data, node, key) {
        const index = node ? node[key] : undefined;
        return typeof index === 'number' && index >= 0 ? data[index] : undefined;
    }
}

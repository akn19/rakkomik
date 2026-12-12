import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { bytesToHex, md5Bytes } from '../engine/Crypto.mjs';

// the API of the mobile website (爱奇艺叭嗒) and the key of its signature (Keiyoushi, zh/iqiyi)
const API = 'https://comic.iqiyi.com';
const API_KEY = '3sj8xof48xjf4tk9f4tk9ypgk9ypg5up';

/*
 * iqiyi comics, as the extension of Keiyoushi (zh/iqiyi) reads them: the signed API of the mobile website
 * (md5 of the path, the query and a key in the header `md5`) instead of the pages of www.iqiyi.com/manhua. The whole
 * list comes from the classification of the API (as HaruNeko reads it), the popular comics when that fails. Chapters
 * that are paid for are not read.
 */
export default class iqiyi extends Connector {
    constructor() {
        super();
        super.id = 'iqiyi';
        super.label = 'iqiyi';
        this.tags = ['manga', 'webtoon', 'chinese'];
        this.url = 'https://bud.m.iqiyi.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');
        // a visitor of the website, as it makes one
        this.qiyiId = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:bud\.m|www|manhua)\.iqiyi\.com$/.test(uri.origin);
    }

    // the API needs no cookie of the website
    async _initializeConnector() {}

    /**
     * A signed request of the API.
     * @param {string} path
     * @param {Object<string, string|number>} params
     */
    async _fetchAPI(path, params) {
        const uri = new URL(path, API);
        for (const [name, value] of Object.entries(params)) {
            uri.searchParams.set(name, value);
        }
        uri.searchParams.set('qiyiId', this.qiyiId);
        uri.searchParams.set('timeStamp', Date.now());
        uri.searchParams.set('srcPlatform', '15');
        uri.searchParams.set('appVer', '3.0.0');
        uri.searchParams.set('agentVersion', 'h5');
        uri.searchParams.set('agentType', '115');
        const request = new Request(uri, this.requestOptions);
        request.headers.set('accept', 'application/json');
        request.headers.set('x-origin', this.url);
        request.headers.set(
            'md5',
            bytesToHex(md5Bytes(uri.pathname + uri.search.slice(1) + API_KEY)),
        );
        const data = await this.fetchJSON(request);
        if (!data || data.data === undefined || data.data === null) {
            throw new Error(`${this.label}: the API answered without data (${uri.pathname})`);
        }
        return data.data;
    }

    /**
     * The number of a comic in a link of the website: /detail_<id>.html, /detail/<id>, ?comicId=<id>.
     * @param {string} link
     * @returns {string|undefined}
     */
    _comicId(link) {
        const uri = new URL(link, this.url);
        const match = uri.pathname.match(/detail[_/](\d+)/) || uri.pathname.match(/reader\/(\d+)_/);
        return match ? match[1] : uri.searchParams.get('comicId') || undefined;
    }

    async _getMangaFromURI(uri) {
        const comicId = this._comicId(uri.href);
        if (!comicId) {
            throw new Error(`${this.label}: no comic at ${uri.href}`);
        }
        const data = await this._fetchAPI('/views/1.0/comicDetail', { comicId });
        return new Manga(this, `/detail_${comicId}.html`, data.title.trim());
    }

    async _getMangas() {
        const mangaList = [];
        try {
            for (let page = 1, run = true; run && page < 1000; page++) {
                const data = await this._fetchAPI('/views/1.0/classify/detail', {
                    three_category: -1,
                    pageSize: 200,
                    pageNum: page,
                    if: 'comics',
                    type: 'list',
                    mode: 9,
                    serialize_status: -1,
                    pay_status: -1,
                    data_type: 21,
                });
                const comics = data.comics || [];
                mangaList.push(
                    ...comics.map((comic) => ({
                        id: `/detail_${comic.id}.html`,
                        title: comic.title.trim(),
                    })),
                );
                run = comics.length > 0;
            }
        } catch (error) {
            if (mangaList.length > 0) {
                throw error;
            }
            // the list of the popular comics, which Keiyoushi reads
            const data = await this._fetchAPI('/views/1.0/classify/popularity_list', {
                type: 1,
                pageSize: 100,
                pageNo: 1,
            });
            return (data.popularityList || []).map((comic) => ({
                id: `/detail_${comic.comicId}.html`,
                title: comic.title.trim(),
            }));
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const data = await this._fetchAPI('/views/1.0/comicDetail', {
            comicId: this._comicId(manga.id),
        });
        // the API names the first episode first
        return (data.episodes || []).reverse().map((episode) => ({
            id: `/reader/${episode.comicId}_${episode.episodeId}.html`,
            title: `${episode.episodeOrder} ${episode.episodeTitle.trim()}`,
        }));
    }

    async _getPages(chapter) {
        const episodeId = chapter.id.match(/_(\d+)\.html$/)[1];
        const data = await this._fetchAPI('/read/pcw/1.0/read', { episodeId });
        if (data.authPass !== 1 || !data.content || data.content.length === 0) {
            throw new Error(`"${chapter.title}" must be paid for on ${this.label}.`);
        }
        return data.content.map((page) => page.imageUrl);
    }
}

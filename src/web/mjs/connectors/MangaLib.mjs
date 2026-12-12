import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * MangaLib as the "libgroup" theme of Keiyoushi reads it: everything from the API of the LibGroup websites, which names
 * the website with the header Site-Id. mangalib.me answers outside the CIS with a block of Cloudflare and sends foreign
 * readers to mangalib.org, so the website is that one (the API is the same).
 */
const SITE_ID = '1';

export default class MangaLib extends Connector {
    constructor() {
        super();
        super.id = 'mangalib';
        super.label = 'MangaLib';
        this.tags = ['manga', 'webtoon', 'russian'];
        this.url = 'https://mangalib.org';
        this.api = 'https://api.cdnlibs.org/api/';
        this.requestOptions.headers.set('x-origin', this.url);
        this.requestOptions.headers.set('x-referer', this.url + '/');
        // the servers of the pictures, the one that the website and Keiyoushi use first ("compress") leads
        this.servers = [];
    }

    canHandleURI(uri) {
        return /^(www\.)?mangalib\.(org|me)$/.test(uri.hostname);
    }

    // the API needs no page of the website: the servers of the pictures are all that is needed beforehand
    async _initializeConnector() {
        const { data } = await this._fetchAPI('constants?fields[]=imageServers');
        const servers = data.imageServers.filter((server) =>
            server.site_ids.map(String).includes(SITE_ID),
        );
        this.servers = ['compress', 'main', 'secondary']
            .map((name) => servers.find((server) => server.id === name))
            .filter(Boolean)
            .map((server) => server.url);
    }

    async _fetchAPI(endpoint) {
        const request = new Request(new URL(endpoint, this.api), this.requestOptions);
        request.headers.set('accept', 'application/json');
        request.headers.set('site-id', SITE_ID);
        return this.fetchJSON(request, 3);
    }

    // the English title as Keiyoushi shows it by default, otherwise the original one
    _title(manga) {
        return (manga.eng_name || manga.name).trim();
    }

    async _getMangaFromURI(uri) {
        // https://mangalib.org/ru/manga/<id>--<slug>
        const slug = uri.pathname.split('/').filter(Boolean).pop();
        const { data } = await this._fetchAPI('manga/' + slug);
        return new Manga(this, '/' + data.slug_url, this._title(data));
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const { data, meta } = await this._fetchAPI(`manga?site_id[]=${SITE_ID}&page=${page}`);
            mangaList.push(
                ...data.map((manga) => ({ id: '/' + manga.slug_url, title: this._title(manga) })),
            );
            run = meta.has_next_page && data.length > 0;
            // the API answers about one request a second
            await this.wait(500);
        }
        return mangaList;
    }

    async _getChapters(manga) {
        // the manga of the former website had a slug without the id ("--"), the API does not know them
        if (!manga.id.includes('--')) {
            throw new Error(
                'The address of this manga changed: update the manga list and add it again.',
            );
        }
        const { data } = await this._fetchAPI('manga' + manga.id + '/chapters');
        return data
            .flatMap((chapter) => {
                const title =
                    `Том ${chapter.volume}. Глава ${chapter.number}` +
                    (chapter.name ? ' - ' + chapter.name : '');
                // every translation of a chapter (branch) that can be read without buying it
                return chapter.branches
                    .filter(
                        (branch) =>
                            !branch.restricted_view || branch.restricted_view.is_open !== false,
                    )
                    .map((branch) => {
                        const search = new URLSearchParams({
                            volume: chapter.volume,
                            number: chapter.number,
                        });
                        let teams = '';
                        if (chapter.branches.length > 1) {
                            search.set('branch_id', branch.branch_id ?? '');
                            teams = (branch.teams || []).map((team) => team.name).join(', ');
                        }
                        return {
                            id: manga.id + '/chapter?' + search.toString(),
                            title: teams ? `${title} [${teams}]` : title,
                        };
                    });
            })
            .reverse();
    }

    async _getPages(chapter) {
        if (!chapter.id.includes('--')) {
            throw new Error('The address of this chapter changed: update the chapter list.');
        }
        if (this.servers.length === 0) {
            await this._initializeConnector();
        }
        const { data } = await this._fetchAPI('manga' + chapter.id);
        return data.pages
            .sort((one, other) => one.slug - other.slug)
            .map((page) =>
                this.createConnectorURI(this.servers.map((server) => server + page.url)),
            );
    }

    // the first server that has the picture (the others mirror it)
    async _handleConnectorURI(payload) {
        let response;
        for (const picture of payload) {
            const request = new Request(picture, this.requestOptions);
            request.headers.set(
                'accept',
                'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
            );
            response = await fetch(request);
            if (response.ok) {
                break;
            }
        }
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }
}

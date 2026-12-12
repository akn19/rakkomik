import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// the images of the pages are XOR-ed with this key (as the extensions of Keiyoushi and HaruNeko undo it)
const IMAGE_KEY = '57e87c8a4d50b7c3456dbab4ab144b200826e62459039c9915d1e5f5e0bf3a51';
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
// the genre "all" of the ranking
const ALL_GENRES = '01jpa35r8sspwk9zw6gz3je678';

/**
 * Lezhin (japanese) left the platform of Lezhin for a website of its own (lezhin.jp) with an API, which is read as the
 * extension of Keiyoushi reads it: no list holds every series, so the ranking and the series of every weekday are joined.
 * Paid episodes and volumes (they need a login and a purchase) are left out, volumes with a free preview are kept.
 */
export default class LezhinJA extends Connector {
    constructor() {
        super();
        super.id = 'lezhin-ja';
        super.label = 'Lezhin (japanese)';
        this.tags = ['webtoon', 'japanese'];
        this.url = 'https://lezhin.jp';
        this.api = this.url + '/api/';
        // the answer of the website to its 18+ prompt for a reader who is not logged in
        this.requestOptions.headers.set('x-cookie', 'ADULT_ENABLE=true');
    }

    canHandleURI(uri) {
        return /^(www\.)?lezhin\.jp$/.test(uri.hostname) && /\/comic\/[^/]+/.test(uri.pathname);
    }

    // the API needs no window
    async _initializeConnector() {}

    async _fetchAPI(path, referer) {
        const request = new Request(new URL(path, this.api), this.requestOptions);
        request.headers.set('x-referer', new URL(referer || '/', this.url).href);
        request.headers.set('accept', 'application/json, text/plain, */*');
        const response = await fetch(request);
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(
                data.message ||
                    `Failed to receive content from "${request.url}" (status: ${response.status})`,
            );
        }
        return data.results;
    }

    async _getMangaFromURI(uri) {
        const id = uri.pathname.match(/\/comic\/([^/]+)/)[1];
        const request = new Request(new URL('/comic/' + id, this.url), this.requestOptions);
        const [title] = await this.fetchDOM(request, 'title');
        return new Manga(this, id, title.textContent.split('｜')[0].trim());
    }

    async _getMangas() {
        const mangas = new Map();
        const add = (id, title) =>
            id && !mangas.has(id) && mangas.set(id, { id, title: title.trim() });
        for (let cursor = undefined, run = true; run;) {
            const params = new URLSearchParams({
                genre_hash_id: ALL_GENRES,
                type: 'daily',
                page_size: 30,
            });
            if (cursor) {
                params.set('cursor', cursor);
            }
            const { data, pagination } = await this._fetchAPI(
                'ranking?' + params.toString(),
                '/ranking',
            );
            data.forEach(({ comic }) => add(comic.id, comic.name));
            cursor = pagination.next;
            run = data.length > 0 && Boolean(cursor) && this._hasNextPage(pagination);
        }
        for (const weekday of WEEKDAYS) {
            const { data } = await this._fetchAPI(
                `serialization/list?page_size=90&week_day=${weekday}`,
                '/serialization',
            );
            // the items of the weekdays carry the series as `title_id` (`id` is another one)
            data.forEach((item) => add(item.title_id || item.id, item.name));
        }
        return [...mangas.values()];
    }

    _hasNextPage(pagination) {
        return pagination.has_more_pages !== undefined
            ? pagination.has_more_pages
            : pagination.current_page < pagination.last_page;
    }

    async _getAllPages(manga, path) {
        const items = [];
        for (let page = 1, run = true; run; page++) {
            const { data, pagination } = await this._fetchAPI(
                `comic/${manga.id}/${path}?page=${page}&page_size=500`,
                `/comic/${manga.id}`,
            );
            items.push(...data);
            run = data.length > 0 && this._hasNextPage(pagination);
        }
        return items;
    }

    async _getChapters(manga) {
        const locked = (item) => item.viewable_type !== 'free' && !item.is_bought;
        const episodes = (await this._getAllPages(manga, 'all-chapters'))
            .flatMap((group) => group.chapters)
            .filter((episode) => !locked(episode))
            .map((episode) => ({
                id: 'chapter/' + episode.hash_id,
                title: episode.name.replace(manga.title, '').trim() || episode.name,
            }));
        // a locked volume opens its free preview pages
        const volumes = (await this._getAllPages(manga, 'volumes'))
            .filter((volume) => !locked(volume) || volume.is_allow_trial)
            .map((volume) => {
                const name = volume.name !== manga.title ? volume.name : '1巻';
                return {
                    id: 'volume/' + volume.hash_id,
                    title:
                        (name.replace(manga.title, '').trim() || name) +
                        (locked(volume) ? ' (試し読み)' : ''),
                };
            });
        return [...episodes, ...volumes].reverse();
    }

    async _getImages(manga, chapter) {
        const viewer = await this._fetchAPI(
            `comic/${manga}/${chapter}/viewer`,
            `/comic/${manga}/${chapter}/viewer`,
        );
        return viewer.image_paths.map((image) => image.image_path);
    }

    async _getPages(chapter) {
        let images;
        try {
            images = await this._getImages(chapter.manga.id, chapter.id);
        } catch (error) {
            if (/not_purchased/.test(error.message)) {
                throw new Error(`The chapter "${chapter.title}" has to be bought first!`);
            }
            throw error;
        }
        return images.map((url) =>
            this.createConnectorURI({ url, manga: chapter.manga.id, chapter: chapter.id }),
        );
    }

    async _handleConnectorURI(payload) {
        const load = (url) => {
            const request = new Request(url, this.requestOptions);
            request.headers.set(
                'x-referer',
                `${this.url}/comic/${payload.manga}/${payload.chapter}/viewer`,
            );
            return fetch(request);
        };
        let response = await load(payload.url);
        // the addresses of the images are signed for a while: an expired one is taken again from the viewer
        if (response.status === 403) {
            const path = new URL(payload.url).pathname;
            const fresh = (await this._getImages(payload.manga, payload.chapter)).find(
                (url) => new URL(url).pathname === path,
            );
            if (fresh) {
                response = await load(fresh);
            }
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        const key = IMAGE_KEY.match(/.{2}/g).map((byte) => parseInt(byte, 16));
        // only the images of the private image host are XOR-ed
        if (new URL(payload.url).hostname.startsWith('private-image.')) {
            for (let index = 0; index < bytes.length; index++) {
                bytes[index] ^= key[index % key.length];
            }
        }
        const data = { mimeType: response.headers.get('content-type'), data: bytes };
        this._applyRealMime(data);
        return data;
    }
}

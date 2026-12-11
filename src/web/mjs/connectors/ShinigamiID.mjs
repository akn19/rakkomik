import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel } from '../engine/Parallel.mjs';

export default class ShinigamiID extends Connector {
    constructor() {
        super();
        super.id = 'shinigamiid';
        super.label = 'Shinigami ID';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = {
            url: 'https://config.shinigami.gg/assets/config/web-host.json',
            domains: /^https:\/\/[\w-]+\.shinigami\.mx$/,
        };
        this.tags = ['manga', 'manhua', 'manhwa', 'indonesian', 'scanlation'];
        this.url = 'https://s1.shinigami.mx';
        // the API moved with the site (it was api.shngm.io), as the extension of Keiyoushi has it since 2026-11-20
        this.apiUrl = 'https://api.shinigami.io/v1/';
        this.config = {
            url: {
                label: 'URL',
                description:
                    'This website changes their URL regularly.\nThis is the last known URL which can also be manually set by the user.',
                input: 'text',
                value: 'https://s1.shinigami.mx',
            },
        };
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
        // the links of the earlier domains (09.shinigami.asia, ...) as well
        return /^https?:\/\/([a-z0-9-]+\.)?shinigami\.(mx|asia)$/.test(uri.origin);
    }

    async _initializeConnector() {
        let uri = new URL(this.url);
        let request = new Request(uri.href, this.requestOptions);
        this.url = await Engine.Request.fetchUI(request, 'window.location.origin');
        console.log(`Assigned URL '${this.url}' to ${this.label}`);
    }

    _apiRequest(path) {
        const request = new Request(new URL(path, this.apiUrl), this.requestOptions);
        request.headers.set('accept', 'application/json');
        return request;
    }

    async _getMangaFromURI(uri) {
        // the page of a series: /series/<id>
        const [, kind, id] = uri.pathname.split('/');
        if (kind !== 'series' || !id) {
            throw new Error(`This is no link of a series of ${this.label}: ${uri.href}`);
        }
        const { data } = await this.fetchJSON(this._apiRequest(`./manga/detail/${id}`));
        return new Manga(this, data.manga_id, data.title.trim());
    }

    /**
     * The list: 100 mangas a page (the most that the API takes). The API does not name the number of pages, so they are
     * asked for three at a time (it takes three requests a second) until one says that there is no next one.
     */
    async _getMangas() {
        const mangas = [];
        for (let offset = 0, more = true; more; offset += 300) {
            const pages = await inParallel(
                [offset, offset + 100, offset + 200],
                (start) =>
                    this.fetchJSON(this._apiRequest(`./manga/list?offset=${start}&limit=100`)),
                { concurrency: 3, perSecond: 3, wait: this.wait.bind(this) },
            );
            for (const { data, meta } of pages) {
                mangas.push(
                    ...data.map((manga) => ({
                        id: manga.manga_id,
                        title: manga.title.trim(),
                        // the time of the latest chapter: the order of the list by the last update
                        updated:
                            Date.parse(manga.latest_chapter_time || manga.updated_at) || undefined,
                    })),
                );
                more = data.length > 0 && !!(meta && meta.has_next);
                if (!more) {
                    break;
                }
            }
        }
        return mangas;
    }

    async _getChapters(manga) {
        // the chapters come in pages that a cursor leads through: 500 a page (12 when the request names no limit)
        const chapters = [];
        for (let cursor = null, more = true; more;) {
            const query = cursor ? `limit=500&cursor=${encodeURIComponent(cursor)}` : 'limit=500';
            const { data, meta } = await this.fetchJSON(
                this._apiRequest(`./chapter/${manga.id}/list?${query}`),
            );
            chapters.push(
                ...data.map((chapter) => ({
                    id: chapter.chapter_id,
                    title: ['Chapter', chapter.chapter_number, chapter.chapter_title]
                        .join(' ')
                        .trim(),
                })),
            );
            cursor = meta.next_cursor;
            more = data.length > 0 && meta.has_next && !!cursor;
        }
        return chapters;
    }

    async _getPages(chapter) {
        const { data } = await this.fetchJSON(this._apiRequest(`./chapter/detail/${chapter.id}`));
        return data.chapter.data.map(
            (image) => new URL(`${data.chapter.path}${image}`, data.base_url).href,
        );
    }
}

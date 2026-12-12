import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { sha256Hex } from '../engine/Crypto.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

// the client id the website signs the requests of its API with (`X-Client-Sig`)
const CLIENT_ID = 'KL9K40zaSyC9K40vOMLLbEcepIFBhUKXwELqxlwTEF';

// the credits the website adds to the images of a chapter
const EXCLUDED_IMAGES = new Set([
    'https://1.bp.blogspot.com/-ZMyVQcnjYyE/W2cRdXQb15I/AAAAAAACDnk/8X1Hm7wmhz4hLvpIzTNBHQnhuKu05Qb0gCHMYCw/s0/LHScan.png',
    'https://s4.imfaclub.com/images/20190814/Credit_LHScan_5d52edc2409e7.jpg',
    'https://s4.imfaclub.com/images/20200112/5e1ad960d67b2_5e1ad962338c7.jpg',
]);

// image hosts that moved, with the one that serves their images now
const IMAGE_HOSTS = new Map([
    ['imfaclub.com', 'j1.jfimv2.xyz'],
    ['s2.imfaclub.com', 'j2.jfimv2.xyz'],
    ['s4.imfaclub.com', 'j4.jfimv2.xyz'],
    ['ihlv1.xyz', 'j1.jfimv2.xyz'],
    ['s2.ihlv1.xyz', 'j2.jfimv2.xyz'],
    ['s4.ihlv1.xyz', 'j4.jfimv2.xyz'],
    ['h1.klimv1.xyz', 'j1.jfimv2.xyz'],
    ['h2.klimv1.xyz', 'j2.jfimv2.xyz'],
    ['h4.klimv1.xyz', 'j4.jfimv2.xyz'],
]);

// The website left the FlatManga theme for its own API (read as the KissLove extension of Keiyoushi reads it)
export default class KissAway extends Connector {
    constructor() {
        super();
        super.id = 'kissaway';
        super.label = 'KLManga';
        this.tags = ['manga', 'raw', 'japanese'];
        this.url = 'https://klz9.com';
        this.requestOptions.headers.set('x-referer', this.url);
    }

    // the website is read through its API: no window is needed
    async _initializeConnector() {}

    // a request of the API, signed with the time and the client id as the website does
    _apiRequest(path) {
        const timestamp = `${Math.floor(Date.now() / 1000)}`;
        const request = new Request(new URL('/api/' + path, this.url), this.requestOptions);
        request.headers.set('X-Client-Ts', timestamp);
        request.headers.set('X-Client-Sig', sha256Hex(`${timestamp}.${CLIENT_ID}`));
        return request;
    }

    // the address of a manga is `/<slug>.html`
    _slugOf(id) {
        return id.replace(/^\//, '').replace(/\.html$/, '');
    }

    async _getMangaFromURI(uri) {
        const manga = await this.fetchJSON(
            this._apiRequest('manga/slug/' + encodeURIComponent(this._slugOf(uri.pathname))),
        );
        return new Manga(this, `/${manga.slug}.html`, manga.name.trim());
    }

    async _getMangas() {
        const page = (number) =>
            this.fetchJSON(
                this._apiRequest(`manga/list?search=&sort=Popular&order=desc&page=${number}`),
            );
        const first = await page(1);
        const rest = await inParallel(pagesFrom(2, first.totalPages || 1), page, {
            concurrency: 2,
            perSecond: 2,
            wait: (ms) => this.wait(ms),
        });
        const seen = new Set();
        return [first, ...rest]
            .flatMap((result) => result.items)
            .map((manga) => ({ id: `/${manga.slug}.html`, title: manga.name.trim() }))
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const slug = this._slugOf(manga.id);
        const { chapters } = await this.fetchJSON(
            this._apiRequest('manga/slug/' + encodeURIComponent(slug)),
        );
        return chapters
            .sort((self, other) => other.chapter - self.chapter)
            .map((chapter) => ({
                id: `${chapter.id}/${slug}-chapter-${chapter.chapter}`,
                title: (chapter.name || '').trim() || `Chapter ${chapter.chapter}`,
            }));
    }

    async _getPages(chapter) {
        const { content } = await this.fetchJSON(
            this._apiRequest('chapter/' + chapter.id.split('/')[0]),
        );
        return content
            .split(/[\r\n]+/)
            .map((line) => line.trim())
            .filter((line) => line && !EXCLUDED_IMAGES.has(line))
            .map((line) => {
                const uri = new URL(line);
                uri.hostname = IMAGE_HOSTS.get(uri.hostname) || uri.hostname;
                return this.createConnectorURI(uri.href);
            });
    }
}

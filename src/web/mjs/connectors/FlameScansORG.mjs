import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// Flame Comics (flamecomics.xyz), as the extension of Keiyoushi (en/flamecomics) reads it: a Next.js website whose pages
// have their data as JSON (`/_next/data/<build>/<page>.json`). The build changes with every deployment of the website:
// it is taken from the home page, again when a page of data is not found.
const CDN = 'https://cdn.flamecomics.xyz/uploads/images/series/';

export default class FlameScansORG extends Connector {
    constructor() {
        super();
        super.id = 'flamescans-org';
        super.label = 'Flame Comics';
        this.tags = ['manga', 'webtoon', 'english'];
        this.url = 'https://flamecomics.xyz';
        this.requestOptions.headers.set('x-referer', this.url + '/');
        this.buildId = undefined;
    }

    async _getMangas() {
        const { series } = await this._fetchData('browse.json');
        return series
            .filter((entry) => entry.series_id)
            .map((entry) => ({ id: '/series/' + entry.series_id, title: entry.title.trim() }));
    }

    async _getMangaFromURI(uri) {
        const id = uri.pathname.split('/').filter(Boolean)[1];
        const { series } = await this._fetchData(`series/${id}.json?id=${id}`);
        return new Manga(this, '/series/' + series.series_id, series.title.trim());
    }

    async _getChapters(manga) {
        const id = manga.id.split('/').filter(Boolean)[1];
        const { chapters } = await this._fetchData(`series/${id}.json?id=${id}`);
        return chapters.map((chapter) => ({
            id: `/series/${chapter.series_id}/${chapter.token}`,
            title: [
                'Chapter',
                Number(chapter.chapter),
                chapter.title && chapter.title.trim() ? '- ' + chapter.title.trim() : '',
            ]
                .join(' ')
                .trim(),
        }));
    }

    async _getPages(chapter) {
        const [, id, token] = chapter.id.split('/').filter(Boolean);
        const data = await this._fetchData(`series/${id}/${token}.json?id=${id}&token=${token}`);
        const { images, release_date: release, series_id: series } = data.chapter;
        return Object.values(images).map(
            (image) =>
                `${CDN}${series}/${data.chapter.token}/${encodeURIComponent(image.name)}?${release}`,
        );
    }

    /**
     * The props of a page of the website, from its data route. A route that is not found belongs to an earlier build: the
     * current one is taken from the home page, and the route is asked once more.
     */
    async _fetchData(path, retry = true) {
        this.buildId = this.buildId || (await this._getBuildId());
        const uri = new URL(`/_next/data/${this.buildId}/${path}`, this.url);
        const response = await this._countedFetch(new Request(uri, this.requestOptions));
        if (response.status === 404 && retry) {
            this.buildId = undefined;
            return this._fetchData(path, false);
        }
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        return (await response.json()).pageProps;
    }

    async _getBuildId() {
        const [script] = await this.fetchDOM(
            new Request(this.url, this.requestOptions),
            'script#__NEXT_DATA__',
        );
        if (!script) {
            throw new Error(`The build of ${this.label} is not in its home page.`);
        }
        return JSON.parse(script.textContent).buildId;
    }
}

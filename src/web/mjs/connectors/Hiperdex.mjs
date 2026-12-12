import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// how many series a request of the list takes
const LIMIT = 100;

// The website reads its series from its tRPC API (/api/trpc/<procedure>), as the Hiper theme of Keiyoushi does
export default class Hiperdex extends Connector {
    constructor() {
        super();
        super.id = 'hiperdex';
        super.label = 'Hiperdex';
        this.tags = ['hentai', 'webtoon', 'english'];
        this.config = {
            url: {
                label: 'URL',
                description:
                    'This website changes their URL regularly.\nThis is the last known URL which can also be manually set by the user.',
                input: 'text',
                value: 'https://hiperdex.tv',
            },
        };
        // the API answers only requests with this header (the Hiperdex extension of Keiyoushi)
        this.requestOptions.headers.set('x-cfg-auth', 'yceqt7qgu004');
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
        return this.url.includes(uri.hostname);
    }

    async _trpc(procedure, input) {
        const uri = new URL(`/api/trpc/${procedure}`, this.url);
        uri.searchParams.set('input', JSON.stringify({ json: input }));
        const request = () => {
            const request = new Request(uri, this.requestOptions);
            request.headers.set('accept', 'application/json');
            request.headers.set('x-referer', this.url + '/');
            return request;
        };
        let response = await fetch(request());
        // the website hands out the cookie that the API asks for with its home page
        if (response.status === 401) {
            await fetch(new Request(this.url, this.requestOptions));
            response = await fetch(request());
        }
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status})`,
            );
        }
        return (await response.json()).result.data.json;
    }

    // a series is addressed as /manga/<slug>
    _slug(id) {
        return new URL(id, this.url).pathname.split('/').filter(Boolean)[1];
    }

    async _getMangaFromURI(uri) {
        const slug = this._slug(uri.href);
        const series = await this._trpc('series.bySlugWithGenres', { slug });
        return new Manga(this, `/manga/${series.slug}`, series.title.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let offset = 0; ; offset += LIMIT) {
            const { hits } = await this._trpc('search.query', {
                q: '',
                filters: {},
                limit: LIMIT,
                offset,
                maxRating: 'pornographic',
            });
            if (!hits || !hits.length) {
                return mangaList;
            }
            mangaList.push(
                ...hits.map((series) => ({
                    id: `/manga/${series.slug}`,
                    title: series.title.trim(),
                })),
            );
        }
    }

    async _getChapters(manga) {
        // the chapters are asked for by the id of the series, which the series of its slug names
        const slug = this._slug(manga.id);
        const series = await this._trpc('series.bySlugWithGenres', { slug });
        const chapters = await this._trpc('series.chapters', { seriesId: series.id });
        return chapters.map((chapter) => {
            const number = String(chapter.number);
            const label = `Chapter ${number}`;
            // a title that names the number is the whole name of the chapter
            const named =
                chapter.title &&
                (chapter.title.match(/\d+(?:\.\d+)?/g) || []).some(
                    (value) => parseFloat(value) === chapter.number,
                );
            return {
                id: JSON.stringify({ slug, number: chapter.number, chapterId: chapter.id }),
                title: chapter.title
                    ? named
                        ? chapter.title
                        : `${label} ${chapter.title}`
                    : label,
            };
        });
    }

    async _getPages(chapter) {
        const { slug, number, chapterId } = JSON.parse(chapter.id);
        const pages = await this._trpc('reader.chapterPages', {
            seriesSlug: slug,
            chapterNumber: number,
            chapterId,
        });
        if (!pages || !pages.length) {
            // Keiyoushi then takes the headers that the reader of the website sends in a WebView (not ported)
            throw new Error('The website gave no images for this chapter!');
        }
        // the WebP image (as HaruNeko takes it): the files of the application know WebP, not AVIF
        return pages
            .sort((a, b) => a.pageOrder - b.pageOrder)
            .map((page) =>
                this.createConnectorURI({
                    url: page.webpUrl || page.avifUrl,
                    referer: this.url + '/',
                }),
            );
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', payload.referer);
        const response = await fetch(request);
        const data = await this._blobToBuffer(await response.blob());
        this._applyRealMime(data);
        return data;
    }
}

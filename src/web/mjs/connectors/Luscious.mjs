import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Luscious, as the Luscious extension of Keiyoushi reads it (src/all/luscious of keiyoushi/extensions-source, 2026-12):
 * the GraphQL API is /graphql/nobatch/ of the website itself (apicdn.luscious.net is gone), the album list needs the
 * interests (audience_ids) and the pictures of an album are listed in a date order ("position" answers 400). The list
 * of pictures names their pages only: the image of a picture comes from api/v1/picture/get, asked when the image is
 * downloaded. The website allows 60 requests a minute to its API.
 */

const AUDIENCES = '+1+10+2+3+5+6+8+9';
const PICTURES_PER_PAGE = 50;

const ALBUM_LIST = `query AlbumList($input: AlbumListInput!) {
    album { list(input: $input) { info { page has_next_page } items } }
}`;

const ALBUM_GET = `query AlbumGet($id: ID!) {
    album { get(id: $id) { ... on Album { id title } ... on MutationError { errors { code message } } } }
}`;

const PICTURE_LIST = `query AlbumListOwnPictures($input: PictureListInput!) {
    picture { list(input: $input) { info { total_items } items { url } } }
}`;

export default class Luscious extends Connector {
    constructor() {
        super();
        super.id = 'luscious';
        super.label = 'Luscious';
        this.tags = ['hentai', 'multi-lingual'];
        this.url = 'https://www.luscious.net';
        this.cdnURL = 'https://ah-img.luscious.net';
        // one request a second keeps within the 60 a minute of the API
        this.apiInterval = 1000;
        this.nextRequest = 0;
    }

    canHandleURI(uri) {
        return /^https?:\/\/(www|members)\.luscious\.net$/.test(uri.origin);
    }

    async _pace() {
        const now = Date.now();
        const start = Math.max(now, this.nextRequest);
        this.nextRequest = start + this.apiInterval;
        if (start > now) {
            await this.wait(start - now);
        }
    }

    _headers(referer) {
        const headers = new Headers(this.requestOptions.headers);
        headers.set('accept', 'application/json');
        headers.set('x-referer', referer || this.url + '/');
        return headers;
    }

    async _fetchGraphQL(operationName, query, variables) {
        const uri = new URL('/graphql/nobatch/', this.url);
        uri.searchParams.set('operationName', operationName);
        uri.searchParams.set('query', query);
        uri.searchParams.set('variables', JSON.stringify(variables));
        await this._pace();
        const data = await this.fetchJSON(
            new Request(uri, { ...this.requestOptions, headers: this._headers() }),
        );
        if (data.errors) {
            throw new Error(data.errors.map((error) => error.message).join('\n'));
        }
        return data.data;
    }

    // `/albums/<slug>_<id>/`: the id
    _albumIdOf(path) {
        const match = (path || '').match(/_(\d+)\/?$/);
        return match ? match[1] : undefined;
    }

    async _getMangaFromURI(uri) {
        const id = this._albumIdOf(uri.pathname);
        const { album } = await this._fetchGraphQL('AlbumGet', ALBUM_GET, { id });
        if (!album.get || album.get.errors) {
            const errors = (album.get && album.get.errors) || [];
            throw new Error(errors.map((error) => error.message).join('\n') || 'Album not found!');
        }
        return new Manga(this, String(album.get.id || id), album.get.title.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const { album } = await this._fetchGraphQL('AlbumList', ALBUM_LIST, {
                input: {
                    display: 'date_newest',
                    page,
                    items_per_page: 30, // the API answers no more than 30
                    filters: [
                        { name: 'album_type', value: 'manga' },
                        { name: 'selection', value: 'all' },
                        { name: 'audience_ids', value: AUDIENCES },
                    ],
                },
            });
            const items = album.list.items || [];
            mangaList.push(
                ...items
                    .map((item) => ({
                        id: String(item.id || this._albumIdOf(item.url)),
                        title: (item.title || '').trim(),
                    }))
                    .filter((manga) => manga.id !== 'undefined'),
            );
            run = items.length > 0 && album.list.info.has_next_page;
        }
        return mangaList;
    }

    async _getChapters(manga) {
        return [
            {
                id: manga.id,
                title: manga.title,
                language: '',
            },
        ];
    }

    async _getPicturePage(album, page) {
        const { picture } = await this._fetchGraphQL('AlbumListOwnPictures', PICTURE_LIST, {
            input: {
                display: 'date_oldest',
                page,
                items_per_page: PICTURES_PER_PAGE,
                filters: [{ name: 'album_id', value: album }],
            },
        });
        return picture.list;
    }

    async _getPages(chapter) {
        const first = await this._getPicturePage(chapter.id, 1);
        const pictures = [...first.items];
        const pages = Math.ceil(first.info.total_items / PICTURES_PER_PAGE);
        for (let page = 2; page <= pages; page++) {
            pictures.push(...(await this._getPicturePage(chapter.id, page)).items);
        }
        return pictures
            .filter((picture) => picture.url)
            .map((picture) => {
                const segments = picture.url.split('/').filter(Boolean);
                return this.createConnectorURI({
                    id: segments[segments.indexOf('id') + 1],
                    page: new URL(picture.url, this.url).href,
                });
            });
    }

    // a link of the API, resolved on the image host
    _resolve(link) {
        return new URL(link, this.cdnURL + '/');
    }

    // the images to try for a picture, the first that exists is the one
    _imagesOf(picture) {
        const thumbnails = picture.thumbnails || [];
        const largest = thumbnails.reduce(
            (max, thumbnail) =>
                !max || thumbnail.width * thumbnail.height > max.width * max.height
                    ? thumbnail
                    : max,
            undefined,
        );
        if (picture.url_to_video) {
            // the gif of a video is on the image host, unsigned, else its .jpg or the still frame
            const video = this._resolve(picture.url_to_video);
            video.host = new URL(this.cdnURL).host;
            video.search = '';
            const gif = video.href.replace(/\.mp4$/, '.gif');
            return [gif, gif.replace(/\.gif$/, '.jpg'), largest && this._resolve(largest.url).href];
        }
        if (picture.url_to_original) {
            return [this._resolve(picture.url_to_original).href];
        }
        return [largest && this._resolve(largest.url).href];
    }

    async _handleConnectorURI(payload) {
        const uri = new URL('/api/v1/picture/get', this.url);
        uri.searchParams.set('id', payload.id);
        await this._pace();
        const response = await fetch(
            new Request(uri, { ...this.requestOptions, headers: this._headers(payload.page) }),
        );
        if (response.status === 404) {
            const answer = await response.json().catch(() => ({}));
            throw new Error(answer.error || `The picture ${payload.id} was not found!`);
        }
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const images = this._imagesOf(await response.json()).filter(Boolean);
        for (const [index, image] of images.entries()) {
            const answer = await fetch(new Request(image, this.requestOptions));
            if (answer.status === 404 && index < images.length - 1) {
                continue;
            }
            const data = await this._blobToBuffer(await answer.blob());
            this._applyRealMime(data);
            return data;
        }
        throw new Error(`The picture ${payload.id} has no image!`);
    }
}

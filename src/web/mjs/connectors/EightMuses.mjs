import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// an album holds pictures and/or other albums (the tiles link to `/porn/album/...` or `/porn/picture/...`)
const ALBUM_TILES = 'a.c-tile[href*="/album/"]:has(source)';
const PICTURE_THUMBNAILS = 'a.c-tile[href*="/picture/"]:has(source) source';

export default class EightMuses extends Connector {
    constructor() {
        super();
        super.id = '8muses';
        super.label = '8 MUSES';
        this.tags = ['hentai', 'porn', 'english'];
        this.url = 'https://comics.8muses.com';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const dom = await this.fetchDOM(request, undefined, 3);
        // the title of the page is "<album> | 8muses ..."
        const title = dom.querySelector('head title').textContent.split(' | ')[0].trim();
        return new Manga(this, uri.pathname, title);
    }

    async _getMangas() {
        let msg =
            'This website does not provide a manga list, please copy and paste the URL containing the images directly from your browser into HakuNeko.';
        throw new Error(msg);
    }

    // the address of the next page of an album, from the number that follows the current one in the pagination
    _nextPage(dom, url) {
        const link = dom.querySelector('.pagination span.current + span a');
        const number = link ? parseInt(link.textContent.trim(), 10) : NaN;
        if (!number) {
            return undefined;
        }
        const uri = new URL(url);
        if (uri.searchParams.has('page')) {
            uri.searchParams.set('page', number);
        } else {
            const segments = uri.pathname.split('/').filter(Boolean);
            if (/^\d+$/.test(segments[segments.length - 1])) {
                segments.pop();
            }
            uri.pathname = '/' + [...segments, number].join('/');
        }
        return uri.href;
    }

    // all pages of an album
    async _fetchAlbum(path) {
        const documents = [];
        for (let url = new URL(path, this.url).href; url;) {
            const dom = await this.fetchDOM(new Request(url, this.requestOptions));
            documents.push(dom);
            url = this._nextPage(dom, url);
        }
        return documents;
    }

    async _getChapters(manga) {
        const documents = await this._fetchAlbum(manga.id);
        // the albums inside the album are chapters of their own, the last one first
        const chapters = documents
            .flatMap((dom) => [...dom.querySelectorAll(ALBUM_TILES)])
            .map((element) => ({
                id: new URL(element.getAttribute('href'), this.url).pathname,
                title: element.textContent.trim(),
                language: '',
            }))
            .reverse();
        // the pictures of the album itself make one chapter, named after the path of the album
        if (documents[0].querySelector(PICTURE_THUMBNAILS)) {
            const path = [
                ...documents[0].querySelectorAll('div.top-menu-breadcrumb ol li a'),
            ].slice(2);
            chapters.push({
                id: manga.id,
                title: path.map((element) => element.textContent.trim()).join(' → ') || manga.title,
                language: '',
            });
        }
        return chapters;
    }

    async _getPages(chapter) {
        const documents = await this._fetchAlbum(chapter.id);
        // the thumbnails link to the full size images in a sibling folder
        const pages = documents
            .flatMap((dom) => [...dom.querySelectorAll(PICTURE_THUMBNAILS)])
            .map((element) => {
                const link = element.dataset.src || element.getAttribute('src');
                return new URL(link, this.url).href.replace('/th/', '/fl/');
            });
        // the pictures of the albums inside the album follow
        const albums = documents.flatMap((dom) => [...dom.querySelectorAll(ALBUM_TILES)]);
        for (const album of albums) {
            const id = new URL(album.getAttribute('href'), this.url).pathname;
            pages.push(...(await this._getPages({ id })));
        }
        return pages;
    }
}

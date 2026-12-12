import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes, bytesToUtf8 } from '../engine/Crypto.mjs';

// MangaOni (manga-oni.com), as the MangaOni extension of Keiyoushi reads it
export default class MangaMx extends Connector {
    constructor() {
        super();
        super.id = 'mangamx';
        super.label = 'MangaMx';
        this.tags = ['manga', 'spanish'];
        this.url = 'https://manga-oni.com';
    }

    /*
     * The pages are plain documents: no window is needed to start. The window of the website was closed before it
     * finished loading, and a check of Cloudflare in front of a request is completed by fetch() on its own.
     */
    async _initializeConnector() {}

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let dom = await this.fetchDOM(request);
        let heading = dom.querySelector('article.manga h1.post-title') || dom.querySelector('h1');
        return new Manga(this, uri.pathname, heading.textContent.trim());
    }

    async _getMangas() {
        let mangaList = [];
        for (let page = 1, run = true; run; page++) {
            let uri = new URL('/directorio', this.url);
            uri.searchParams.set('genero', 'false');
            uri.searchParams.set('estado', 'false');
            uri.searchParams.set('filtro', 'visitas');
            uri.searchParams.set('tipo', 'false');
            uri.searchParams.set('adulto', 'false');
            uri.searchParams.set('orden', 'desc');
            uri.searchParams.set('p', page);
            let dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            let mangas = [...dom.querySelectorAll('#article-div a')].map((element) => {
                // the name is in the second block of the card, after the cover
                let name =
                    element.querySelector('div:nth-child(2)') ||
                    element.querySelector('span') ||
                    element;
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: name.textContent.trim(),
                };
            });
            mangaList.push(...mangas);
            run = mangas.length > 0 && !!dom.querySelector('ul.pagination a[rel="next"]');
        }
        return mangaList;
    }

    async _getChapters(manga) {
        let request = new Request(new URL(manga.id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, 'div#c_list a');
        return data.map((element) => {
            let id = this.getRootRelativeOrAbsoluteLink(element, this.url);
            // the identifiers of the chapters never had the cascading view of the reader
            if (id.endsWith('cascada/')) {
                id = id.slice(0, -8);
            }
            // the number and the date of the chapter are in elements of their own
            let title = element.cloneNode(true);
            title.querySelectorAll('span, b').forEach((bloat) => bloat.remove());
            return {
                id: id,
                title: (title.textContent.trim() || element.textContent)
                    .replace(/\s+/g, ' ')
                    .trim(),
                language: 'es',
            };
        });
    }

    /*
     * A script of the reader holds the list of the images as base64 (unicap = '...'): the folder of the images, then
     * after `||` the names of the files as an array.
     */
    async _getPages(chapter) {
        let request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        let scripts = await this.fetchDOM(request, 'script');
        let script = scripts
            .map((element) => element.textContent)
            .find((text) => text.includes('unicap'));
        if (!script) {
            throw new Error('The list of pages was not found!');
        }
        let encoded = script.split("'")[1] || '';
        // the website adds characters to the end that are not part of the base64
        encoded = encoded.slice(0, encoded.length - (encoded.length % 4));
        let decoded = bytesToUtf8(base64ToBytes(encoded));
        let folder = decoded.split('||')[0];
        let files = decoded.slice(decoded.indexOf('[') + 1, decoded.indexOf(']')).split(',');
        return files
            .map((file) => file.trim().replace(/^"|"$/g, ''))
            .filter(Boolean)
            .map((file) => this.getAbsolutePath(folder + file, request.url));
    }
}

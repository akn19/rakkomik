import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { hexToBytes, bytesToUtf8 } from '../engine/Crypto.mjs';

/*
 * The reader builds its images with Alpine.js from a list that only the scripts of the page know: every template of
 * Alpine that repeats an image is evaluated in the scope of the page, the one that gives a list of distinct addresses
 * is the list of the pages (the assets/pages.js of the Kumanga extension of Keiyoushi). The scripts of the page may
 * take a moment, so it is asked again until it answers.
 */
const pagesScript = `
    new Promise((resolve, reject) => {
        const read = () => {
            if (!window.Alpine) return null;
            const forAttr = window.Alpine.prefixed('for');
            const bindAttr = window.Alpine.prefixed('bind:');
            const findImg = (root) =>
                root.querySelector('img') ?? [...root.querySelectorAll('template')].map((t) => findImg(t.content)).find(Boolean);
            const lists = [...document.querySelectorAll('template[' + CSS.escape(forAttr) + ']')]
                .map((loop) => {
                    const binding = [...(findImg(loop.content)?.attributes ?? [])].find(
                        (a) => (a.name.startsWith(':') || a.name.startsWith(bindAttr)) && a.name.endsWith('src'),
                    );
                    const [, item, index, list] =
                        loop.getAttribute(forAttr).match(/^\\s*\\(?\\s*([\\w$]+)\\s*(?:,\\s*([\\w$]+))?\\s*\\)?\\s+(?:in|of)\\s+([\\s\\S]+)$/) ?? [];
                    if (!binding || !list) return null;
                    const items = window.Alpine.evaluate(loop, list);
                    if (!Array.isArray(items) || items.length === 0) return null;
                    return [...items].map((value, i) =>
                        window.Alpine.evaluate(loop, binding.value, { scope: { [item]: value, ...(index ? { [index]: i } : {}) } }),
                    );
                })
                .filter(Boolean);
            const [pages] = lists;
            return lists.length === 1 && pages.every((src) => typeof src === 'string') && new Set(pages).size === pages.length ? pages : null;
        };
        const started = Date.now();
        const poll = () => {
            let pages = null;
            try {
                pages = read();
            } catch (error) {
                pages = null;
            }
            if (pages && pages.length > 0) {
                resolve(pages);
            } else if (Date.now() - started > 20000) {
                reject(new Error('The list of pages was not found!'));
            } else {
                setTimeout(poll, 500);
            }
        };
        poll();
    });
`;

// KuManga, as the Kumanga extension of Keiyoushi reads it
export default class KuManga extends Connector {
    constructor() {
        super();
        super.id = 'kumanga';
        super.label = 'KuManga';
        this.tags = ['manga', 'spanish'];
        this.url = 'https://www.kumanga.com';
        this.requestOptions.headers.set('x-referer', this.url);
    }

    async _getMangaFromURI(uri) {
        let match = uri.pathname.match(/^\/manga\/\d+/);
        if (!match) {
            // the page of a chapter (/manga/c/..., /manga/leer/...) links to its manga
            let links = await this.fetchDOM(new Request(uri, this.requestOptions), 'a[href]');
            let link = links
                .map((element) => new URL(element.getAttribute('href'), uri))
                .find((address) => /^\/manga\/\d+\//.test(address.pathname));
            match = link ? link.pathname.match(/^\/manga\/\d+/) : null;
        }
        if (!match) {
            throw new Error(`The link "${uri.href}" leads to no manga!`);
        }
        let request = new Request(new URL(match[0], this.url), this.requestOptions);
        let data = await this.fetchDOM(request, 'h1.media-name__main');
        // the heading holds the alternative names in elements of its own
        let title = [...data[0].childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent)
            .join('')
            .trim();
        return new Manga(this, match[0], title || data[0].textContent.trim());
    }

    async _getMangas() {
        let mangaList = [];
        for (let page = 1, run = true; run; page++) {
            let uri = new URL('/mangalist', this.url);
            uri.searchParams.set('page', page);
            let dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            let mangas = [...dom.querySelectorAll('li.km-li-crd')].map((element) => {
                // the card opens its manga with a script: window.location.href='/manga/<id>/<slug>'
                let link = (element.getAttribute('onclick') || '').split("'")[1] || '';
                let path = new URL(link, this.url).pathname;
                return {
                    id: (path.match(/^\/manga\/\d+/) || [path])[0],
                    title: element.querySelector('.km-title-p-card').textContent.trim(),
                };
            });
            mangaList.push(...mangas);
            run =
                mangas.length > 0 &&
                [...dom.querySelectorAll('.section-nav-pagination a[href]')].some((link) =>
                    link.querySelector('.fa-chevron-right'),
                );
            if (run) {
                // the website allows two requests a second
                await this.wait(500);
            }
        }
        return mangaList;
    }

    async _getChapters(manga) {
        let request = new Request(new URL(manga.id, this.url), this.requestOptions);
        let dom = await this.fetchDOM(request);
        let chapters = [...dom.querySelectorAll('.media-chapters-list a.media-chapter__link')].map(
            (element) => {
                let number = element.querySelector('.media-chapter__name strong');
                let name = element.querySelector('.media-chapter__name .no_mobil');
                let title = (number || element).textContent.trim();
                if (name && name.textContent.trim()) {
                    title += ': ' + name.textContent.trim();
                }
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: title,
                    language: '',
                };
            },
        );
        // the list of the page leaves out the older chapters, a script of the page has them
        let mangaId = manga.id.split('/')[2];
        let script = [...dom.querySelectorAll('script')]
            .map((element) => element.textContent)
            .find((text) => text.includes('OTHER_CHAPTERS'));
        let match = (script || '').match(/OTHER_CHAPTERS\s*=\s*(\[[\s\S]*\])\s*;/);
        let others = [];
        try {
            others = match ? JSON.parse(match[1]) : [];
        } catch (error) {
            console.warn(`${this.label}: the older chapters could not be read`, error);
        }
        return chapters.concat(
            others.map((chapter) => {
                return {
                    id: `/manga/${mangaId}/capitulo/${chapter.NumCap}`,
                    title: ['Capítulo ' + chapter.NumCap, chapter.title].filter(Boolean).join(': '),
                    language: '',
                };
            }),
        );
    }

    // a chapter leads to the upload that is shown, the reader of the upload has the same identifier
    async _getReaderURL(chapter) {
        let uri = new URL(chapter.id, this.url);
        if (uri.pathname.startsWith('/manga/leer/')) {
            return uri;
        }
        let response = await fetch(new Request(uri, this.requestOptions));
        let upload = new URL(response.url || uri.href);
        if (!response.redirected && upload.pathname === uri.pathname) {
            let button = this.createDOM(await response.text()).querySelector('a.readButton');
            if (!button) {
                return undefined;
            }
            upload = new URL(button.getAttribute('href'), uri);
        }
        let identifier = upload.pathname.split('/').filter(Boolean).pop();
        return new URL('/manga/leer/' + identifier, this.url);
    }

    async _getPages(chapter) {
        let reader = await this._getReaderURL(chapter);
        if (!reader) {
            return [];
        }
        let request = new Request(reader, this.requestOptions);
        let paths = await Engine.Request.fetchUI(request, pagesScript, 30000);
        return paths.map((path) => {
            let image = new URL(path, reader);
            // some images go through an address of the website that names the real one in hex
            let source = image.searchParams.get('src');
            if (source && /^(?:[0-9A-Fa-f]{2})+$/.test(source)) {
                try {
                    image = new URL(bytesToUtf8(hexToBytes(source)));
                } catch {
                    // not an address: the image stays as it is
                }
            }
            // Google refuses its images to the referer of the website
            return image.hostname.endsWith('.googleusercontent.com')
                ? this.createConnectorURI(image.href)
                : image.href;
        });
    }

    async _handleConnectorURI(payload) {
        let request = new Request(payload, this.requestOptions);
        request.headers.delete('x-referer');
        let response = await fetch(request);
        let data = await this._blobToBuffer(await response.blob());
        this._applyRealMime(data);
        return data;
    }
}

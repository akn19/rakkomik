import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * AsmHentai, as the AsmHentai extension of Keiyoushi reads it (src/all/asmhentai on the galleryadults theme of
 * keiyoushi/extensions-source, 2026-12): plain requests of the gallery pages, no window. A gallery is /g/<id>/, its
 * images are its thumbnails without the "t" before the extension; galleries of more than 10 pages show the first
 * thumbnails only, the site's thumbs_loader.php gives the remaining ones.
 */
export default class AsmHentai extends Connector {
    constructor() {
        super();
        super.id = 'asmhentai';
        super.label = 'AsmHentai';
        this.tags = ['hentai', 'multi-lingual'];
        this.url = 'https://asmhentai.com';
    }

    // nothing to prepare: the pages are plain requests, and fetch() passes an anti-bot check on its own
    async _initializeConnector() {}

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, 'div.book_page div.info h1', 3);
        let id = uri.pathname;
        let element = data[0];
        this.cfMailDecrypt(element);
        let title = element.textContent.trim();
        return new Manga(this, id, title);
    }

    async _getMangas() {
        let msg =
            'This website provides a manga list that is to large to scrape, please copy and paste the URL containing the images directly from your browser into HakuNeko.';
        throw new Error(msg);
    }

    async _getChapters(manga) {
        return [{ ...manga, language: '' }];
    }

    // the address of an image element (Keiyoushi: imgAttr), `<img>` is a `<source>` for a connector
    _imageOf(element, base) {
        const link =
            element.dataset.cfsrc ||
            element.dataset.src ||
            element.dataset.lazySrc ||
            (element.getAttribute('srcset') || '').split(' ')[0] ||
            element.getAttribute('src');
        return link ? new URL(link, base).href : undefined;
    }

    // the full image of a thumbnail: ".../12t.jpg" => ".../12.jpg"
    _fullImage(thumbnail) {
        return thumbnail.replace(/t(\.\w+)(\?.*)?$/, '$1$2');
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions), undefined, 3);
        const input = (id) => {
            const element = dom.querySelector(`input[id="${id}"]`);
            return element ? element.value : '';
        };
        const thumbnails = [...dom.querySelectorAll('.preview_thumb a source')]
            .map((element) => this._imageOf(element, uri.href))
            .filter(Boolean);
        // only galleries of more than 10 pages have it
        const total = parseInt(input('t_pages')) || 0;
        if (total > thumbnails.length) {
            const more = await this._getMoreThumbnails(dom, uri, input, total, thumbnails.length);
            if (more.length > 0) {
                thumbnails.push(...more);
            } else {
                // the remaining thumbnails are numbered like the first one: <server>/<dir>/<id>/<n>t.<extension>
                const first = thumbnails[0] || '';
                const folder = first.slice(0, first.lastIndexOf('/') + 1);
                const extension = first.split('.').pop();
                for (let page = thumbnails.length + 1; page <= total; page++) {
                    thumbnails.push(`${folder}${page}t.${extension}`);
                }
            }
        }
        return thumbnails.map((thumbnail) => this._fullImage(thumbnail));
    }

    // the thumbnails that the gallery page leaves out (type 2: all remaining ones)
    async _getMoreThumbnails(dom, uri, input, total, loaded) {
        const form = new URLSearchParams({
            id: input('load_id'),
            dir: input('load_dir'),
            visible_pages: loaded,
            t_pages: total,
            type: 2,
        });
        const token = dom.querySelector('[name="csrf-token"]');
        if (token && token.content) {
            form.set('_token', token.content);
        }
        const headers = new Headers(this.requestOptions.headers);
        headers.set('content-type', 'application/x-www-form-urlencoded; charset=UTF-8');
        headers.set('x-requested-with', 'XMLHttpRequest');
        headers.set('x-referer', uri.href);
        const request = new Request(new URL('/inc/thumbs_loader.php', this.url), {
            ...this.requestOptions,
            method: 'POST',
            body: form.toString(),
            headers,
        });
        const data = await this.fetchDOM(request, 'a source');
        return data.map((element) => this._imageOf(element, uri.href)).filter(Boolean);
    }
}

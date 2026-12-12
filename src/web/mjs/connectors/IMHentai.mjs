import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// the file types of the images, by the first letter of their entry in the gallery data
const EXTENSIONS = { p: 'png', b: 'bmp', g: 'gif', w: 'webp' };

/**
 * A gallery of the website as the GalleryAdults theme of Keiyoushi reads it (similar to AsmHentai, HentaiFox): the
 * gallery page holds the folder of its images (`#load_dir`, `#load_id`, `#load_server`) and their types
 * (`$.parseJSON('...')`). Plain requests are enough, the website needs no browser window.
 */
export default class IMHentai extends Connector {
    constructor() {
        super();
        super.id = 'imhentai';
        super.label = 'IMHentai';
        this.tags = ['hentai', 'english'];
        this.url = 'https://imhentai.xxx';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    // nothing to prepare: an anti-bot check is completed by the requests themselves
    async _initializeConnector() {}

    async _getMangaFromURI(uri) {
        // a gallery (/gallery/<id>/) or one of its pages (/view/<id>/<page>/)
        const id = uri.pathname.split('/').filter(Boolean)[1];
        const path = `/gallery/${id}/`;
        const request = new Request(new URL(path, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div.gallery_first h1, div.right_details h1', 3);
        return new Manga(this, path, data[0].textContent.trim());
    }

    async _getMangas() {
        let msg =
            'This website provides a manga list that is to large to scrape, please copy and paste the URL containing the images directly from your browser into HakuNeko.';
        throw new Error(msg);
    }

    async _getChapters(manga) {
        return [{ ...manga, language: '' }];
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        const input = (id) => this._inputValue(dom, id);
        // the images are on a numbered server of the website, or on the host of the cover
        const server = input('load_server');
        const cover = dom.querySelector('.left_cover source');
        const host = server
            ? `m${server}.${uri.hostname}`
            : cover && new URL(this._imageLink(cover), this.url).hostname;
        const folder = `https://${host}/${input('load_dir')}/${input('load_id')}`;

        // the types of the images: {"1":"j,1100,1148","2":"p,728,689",...}
        const script = [...dom.querySelectorAll('script')].find((element) =>
            element.text.includes('$.parseJSON('),
        );
        if (script && host) {
            const images = JSON.parse(script.text.split("$.parseJSON('")[1].split("');")[0].trim());
            return Object.keys(images)
                .sort((one, other) => parseInt(one, 10) - parseInt(other, 10))
                .map((key) => {
                    const type = String(images[key]).split(',')[0];
                    return `${folder}/${key}.${EXTENSIONS[type] || 'jpg'}`;
                });
        }
        return this._getPagesFromThumbnails(dom, uri);
    }

    // without the gallery data: the thumbnails (`<page>t.<ext>`) lead to the images, the website hands out the missing ones
    async _getPagesFromThumbnails(dom, uri) {
        const input = (id) => this._inputValue(dom, id);
        const thumbnails = [...dom.querySelectorAll('.gthumb a source')].map((element) =>
            this._imageLink(element),
        );
        const total = parseInt(input('load_pages'), 10) || 0;
        if (total > thumbnails.length) {
            const form = new URLSearchParams({
                u_id: input('gallery_id'),
                g_id: input('load_id'),
                img_dir: input('load_dir'),
                visible_pages: thumbnails.length,
                total_pages: total,
                // 2 asks for all the remaining pages
                type: 2,
            });
            const token = dom.querySelector('meta[name="csrf-token"]');
            if (token && token.content) {
                form.set('_token', token.content);
            }
            if (input('load_server')) {
                form.set('server', input('load_server'));
            }
            const request = new Request(new URL('/inc/thumbs_loader.php', this.url), {
                ...this.requestOptions,
                method: 'POST',
                body: form.toString(),
                headers: new Headers(this.requestOptions.headers),
            });
            request.headers.set('content-type', 'application/x-www-form-urlencoded; charset=UTF-8');
            request.headers.set('x-requested-with', 'XMLHttpRequest');
            const more = await this.fetchDOM(request, 'a source');
            thumbnails.push(...more.map((element) => this._imageLink(element)));
        }
        return thumbnails
            .map((link) => new URL(link, uri).href)
            .map((link) => link.replace(/t\.([a-z]+)$/i, '.$1'));
    }

    // the value of a hidden field of the gallery page
    _inputValue(dom, id) {
        const element = dom.querySelector(`input[id="${id}"]`);
        return element ? (element.getAttribute('value') || '').trim() : '';
    }

    // the address of an image, also when it is loaded lazily
    _imageLink(element) {
        const link =
            element.dataset.cfsrc ||
            element.dataset.src ||
            element.dataset.lazySrc ||
            (element.getAttribute('srcset') || '').split(' ')[0] ||
            element.getAttribute('src');
        return link.trim();
    }
}

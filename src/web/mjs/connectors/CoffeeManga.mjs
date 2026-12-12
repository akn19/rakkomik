import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * The website runs the ImperioManhwa theme (Laravel with Inertia, as the Keiyoushi multisrc reads it): every page holds
 * its data as JSON in `script[data-page="app"]`. The reader shows the first images in that data and seals the others:
 * its own script opens them, so a chapter with sealed images is read in a window of the website.
 */
export default class CoffeeManga extends Connector {
    constructor() {
        super();
        super.id = 'coffeemanga';
        super.label = 'Coffee Manga';
        this.tags = ['manga', 'english', 'webtoon'];
        this.url = 'https://coffeemanga.net';
        this.requestOptions.headers.set('x-referer', this.url);
    }

    async _getPageData(uri) {
        const [script] = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            'script[data-page="app"]',
        );
        return JSON.parse(script.textContent);
    }

    // a series is addressed as /manga/<slug>/
    async _getMangaFromURI(uri) {
        const slug = uri.pathname.split('/').filter(Boolean)[1];
        const { props } = await this._getPageData(new URL(`/manga/${slug}/`, this.url));
        return new Manga(this, props.series.url, props.series.title.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, next = true; next; page++) {
            const uri = new URL(page > 1 ? `/manga/page/${page}/` : '/manga/', this.url);
            uri.searchParams.set('orden', 'alfabetico');
            const { props } = await this._getPageData(uri);
            mangaList.push(
                ...props.series.map((series) => ({ id: series.url, title: series.title.trim() })),
            );
            next = Boolean(props.pagination.next) && props.series.length > 0;
            // the website takes 2 requests a second (Keiyoushi)
            await this.wait(500);
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const { props } = await this._getPageData(new URL(manga.id, this.url));
        let chapters = props.chapters;
        // the page shows the first chapters, the whole list is a JSON file next to it
        if (props.chapters_pagination.last > 1) {
            const uri = new URL(
                `${props.paths.chapters}.json`,
                new URL(props.series.url, this.url),
            );
            const request = new Request(uri, this.requestOptions);
            request.headers.set('accept', 'application/json');
            chapters = (await this.fetchJSON(request)).items;
        }
        // locked chapters need coins (Keiyoushi hides them)
        return chapters
            .filter((chapter) => !chapter.locked)
            .map((chapter) => ({
                id: `${props.series.url}${chapter.slug}/`,
                title: chapter.label.trim(),
            }));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const page = await this._getPageData(request.url);
        if (page.component === 'Reader/Locked') {
            throw new Error('This chapter is locked (it needs coins on the website)!');
        }
        const images = page.props.dims.length
            ? await Engine.Request.fetchUI(request, this._sealedPagesScript(), 60000)
            : page.props.pages.map((entry) => this._image(entry));
        return images.map((image) =>
            this.createConnectorURI({ url: new URL(image, this.url).href, referer: request.url }),
        );
    }

    // the full image, else the widest of the srcset
    _image(entry) {
        return entry.src || entry.srcset.split(', ').pop().split(' ')[0];
    }

    /*
     * Runs in the page of the chapter, as the reader of Keiyoushi (assets/reader.js) does in its WebView: the module of
     * the website opens the key of the reader, which names the manifest of the sealed images and how it is encoded. A
     * manifest that asks for a Turnstile token (status 428) is not answered.
     */
    _sealedPagesScript() {
        return `
            (async () => {
                const page = JSON.parse(document.querySelector('script[data-page="app"]').textContent);
                const props = page.props;
                const image = (entry) => entry.src || entry.srcset.split(', ').pop().split(' ')[0];
                const entry = await import(document.querySelector('script[type="module"][src*="/build/assets/"]').src);
                const openReader = Object.values(entry)
                    .flatMap((value) => (value && typeof value === 'object' ? Object.values(value) : [value]))
                    .find((fn) => typeof fn === 'function' && Function.prototype.toString.call(fn).includes('rk|') && Function.prototype.toString.call(fn).includes('ks|'));
                if (!openReader) throw new Error('The reader of the website was not found!');
                const reader = openReader(props.reader, props.chapter.id);
                if (!reader) throw new Error('The reader of the website is sealed!');
                const url = new URL(reader.ep.replace(/^\\/*/, '/') + '/' + props.chapter.id, location.origin);
                url.searchParams.set(reader.p[0], props.series.slug);
                url.searchParams.set(reader.p[2], reader.q);
                const response = await fetch(url, { headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json' } });
                if (response.status === 428) throw new Error('The images of this chapter need a Turnstile check of the website!');
                if (!response.ok) throw new Error('The images of this chapter were refused (status ' + response.status + ')!');
                const body = await response.json();
                const envelope = Math.floor(reader.v / 3);
                const manifest = envelope === 1 && Array.isArray(body) ? { c: body[0], d: body[2] }
                    : envelope === 2 && !Array.isArray(body) ? body.r : body;
                if (manifest.c !== props.chapter.id) throw new Error('The manifest is the one of another chapter!');
                const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
                let data = manifest.d;
                if (reader.v % 3 === 1) {
                    data = new TextDecoder().decode(bytes(data));
                } else if (reader.v % 3 === 2) {
                    const key = reader.k.match(/../g).map((hex) => parseInt(hex, 16));
                    data = new TextDecoder().decode(bytes(data).map((byte, index) => byte ^ key[index % key.length]));
                }
                const sealed = new Map(JSON.parse(data)
                    .filter((row) => row && Number.isInteger(row.n))
                    .map((row) => [row.n, row]));
                const inline = props.pages.length;
                return [...props.pages.map(image), ...props.dims.map((_, index) => {
                    const row = sealed.get(inline + index + 1);
                    if (!row) throw new Error('The image ' + (inline + index + 1) + ' is missing!');
                    return image(row);
                })];
            })();
        `;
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

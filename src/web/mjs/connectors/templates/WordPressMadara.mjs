import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';
import {
    base64ToBytes,
    bytesToBase64,
    bytesToUtf8,
    hexToBytes,
    opensslAesDecrypt,
    utf8ToBytes,
} from '../../engine/Crypto.mjs';

// Theme: https://mangabooth.com/product/wp-manga-theme-madara/
// It follows the Madara multisrc of Keiyoushi (lib-multisrc/madara): Madara.kt reads the list through admin-ajax.php,
// MadaraNoAjax.kt from the pages of the directory, MadaraBase.kt has the chapters and the pages.
export default class WordPressMadara extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.url = undefined;
        // the folder of the WordPress installation on the website, in front of /wp-admin/ (e.g. '/es')
        this.path = '';
        /*
         * Where the list of mangas comes from:
         * 'ajax': the archive that admin-ajax.php renders page by page (`madara_load_more`)
         * 'archive': the pages of the directory of the website (/<mangaSubString>/page/<n>/), for websites that answer
         *            the ajax request with nothing
         */
        this.listMode = 'ajax';
        // the directory of the series on the website (/manga/<slug>/)
        this.mangaSubString = 'manga';
        // the template of the theme that renders the entries of the archive for `madara_load_more`
        this.ajaxTemplate = 'madara-core/content/content-archive';
        /*
         * Where the list of chapters comes from:
         * 'auto': the page of the manga, or the endpoints below ('ajax' first) when the page loads its chapters later
         * 'page': the page of the manga
         * 'ajax': POST <manga>/ajax/chapters/
         * 'ajax-paginated': POST <manga>/ajax/chapters/?t=<n>, page by page
         * 'admin-ajax': admin-ajax.php with `manga_get_chapters` and the post id of the manga
         * 'admin-ajax-json': admin-ajax.php with `wp-manga-get-chapters`, which answers JSON with the list in it
         */
        this.chapterMode = 'auto';
        // the parameter of the page in 'ajax-paginated' mode
        this.chapterAjaxPaginatedParam = 't';

        this.queryMangas = [
            'div.post-title h2 a',
            'div.post-title h3 a',
            'div.post-title h5 a',
            'div.page-item-detail .post-title a',
            '.manga__item .post-title a',
        ].join(', ');
        this.queryChapters = 'li.wp-manga-chapter > a, li.wp-manga-chapter div.chapter-link a';
        // the title of a chapter in its link or in its entry (li, or the parent of the link), when the link holds more
        this.queryChaptersTitle = undefined;
        // what in the link of a chapter is no part of its title
        this.queryChaptersTitleBloat = 'span.chapter-release-date';
        // `img` is `source` in a page that went through fetchDOM; text chapters may hold the images in their content
        this.queryPages = [
            'div.page-break source',
            'li.blocks-gallery-item source',
            'div.reading-content .text-left source',
        ].join(', ');
        // the attributes of an image of a chapter, lazy loaders first (`srcset` gives its largest image)
        this.imageAttributes = [
            'data-url',
            'data-src',
            'data-lazy-src',
            'data-lzl-src',
            'data-cfsrc',
            'data-manga-src',
            'srcset',
            'src',
        ];
        this.queryTitleForURI = 'head meta[property="og:title"]';
        this.queryPlaceholder = '[id^="manga-chapters-holder"][data-id]';
    }

    _createMangaRequest(page) {
        if (this.listMode === 'archive') {
            const pathname =
                `${this.path}/${this.mangaSubString}/` + (page > 1 ? `page/${page}/` : '');
            const uri = new URL(pathname, this.url);
            // a stable order, so that no manga moves to another page while the pages are read
            uri.searchParams.set('m_orderby', 'alphabet');
            return new Request(uri, this.requestOptions);
        }
        const form = new URLSearchParams();
        form.append('action', 'madara_load_more');
        form.append('page', page);
        form.append('template', this.ajaxTemplate);
        form.append('vars[paged]', '1');
        form.append('vars[template]', 'archive');
        form.append('vars[posts_per_page]', '250');
        form.append('vars[post_type]', 'wp-manga');
        form.append('vars[post_status]', 'publish');
        form.append('vars[manga_archives_item_layout]', 'big_thumbnail');
        // inject `madara.query_vars` into any website using wp-madara to see full list of supported vars
        return this._createAjaxRequest(
            new URL(this.path + '/wp-admin/admin-ajax.php', this.url),
            form,
            this.url,
        );
    }

    // a request as the scripts of the theme send it (some websites refuse others)
    _createAjaxRequest(uri, form, referer) {
        const headers = new Headers(this.requestOptions.headers);
        headers.set('x-requested-with', 'XMLHttpRequest');
        headers.set('x-referer', referer);
        if (form) {
            headers.set('content-type', 'application/x-www-form-urlencoded');
        }
        return new Request(uri, {
            ...this.requestOptions,
            method: 'POST',
            body: form ? form.toString() : '',
            headers,
        });
    }

    async _getMangas() {
        const mangaList = [];
        const known = new Set();
        // some websites answer a page after the last one with the last one again: two pages without a new manga end the list
        for (let page = this.listMode === 'archive' ? 1 : 0, idle = 0; idle < 2; page++) {
            const mangas = await this._getMangasFromPage(page);
            if (mangas.length === 0) {
                break;
            }
            const fresh = mangas.filter((manga) => !known.has(manga.id) && known.add(manga.id));
            mangaList.push(...fresh);
            idle = fresh.length > 0 ? 0 : idle + 1;
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        let request = this._createMangaRequest(page);
        let data = await this.fetchDOM(request, this.queryMangas);
        return data
            .filter((element) => element.getAttribute('href'))
            .map((element) => {
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                    title: (element.text.trim() || element.title || '').trim(),
                };
            });
    }

    // the post id of the manga on its page
    _getPostID(dom) {
        const placeholder = dom.querySelector(this.queryPlaceholder);
        if (placeholder) {
            return placeholder.dataset.id;
        }
        const rating = dom.querySelector('input.rating-post-id');
        if (rating && rating.value) {
            return rating.value;
        }
        const post = dom.querySelector('a[data-post]');
        if (post && post.dataset.post) {
            return post.dataset.post;
        }
        const shortlink = dom.querySelector('link[rel="shortlink"]');
        return shortlink
            ? new URL(shortlink.getAttribute('href'), this.url).searchParams.get('p')
            : null;
    }

    async _getChaptersAjaxOld(dataID, referer) {
        let uri = new URL(this.path + '/wp-admin/admin-ajax.php', this.url);
        const form = new URLSearchParams({ action: 'manga_get_chapters', manga: dataID });
        const request = this._createAjaxRequest(uri, form, referer || this.url);
        const data = await this.fetchDOM(request, this.queryChapters);
        if (data.length) {
            return data;
        } else {
            throw new Error('No chapters found (old ajax endpoint)!');
        }
    }

    async _getChaptersAjaxJSON(dataID, referer) {
        let uri = new URL(this.path + '/wp-admin/admin-ajax.php', this.url);
        const form = new URLSearchParams({
            action: 'wp-manga-get-chapters',
            manga_id: dataID,
            offset: '0',
        });
        const request = this._createAjaxRequest(uri, form, referer || this.url);
        const { data } = await this.fetchJSON(request);
        if (!data || !data.html) {
            throw new Error(
                `No chapters found (${(data && data.message) || 'json ajax endpoint'})!`,
            );
        }
        return [...this.createDOM(data.html).querySelectorAll(this.queryChapters)];
    }

    _getChaptersAjaxURL(mangaID) {
        const uri = new URL(mangaID, this.url);
        uri.pathname = uri.pathname.replace(/\/*$/, '/ajax/chapters/');
        uri.search = '';
        return uri;
    }

    async _getChaptersAjax(mangaID) {
        const uri = this._getChaptersAjaxURL(mangaID);
        const request = this._createAjaxRequest(uri, null, new URL(mangaID, this.url).href);
        const data = await this.fetchDOM(request, this.queryChapters);
        if (data.length) {
            return data;
        } else {
            throw new Error('No chapters found (new ajax endpoint)!');
        }
    }

    // the chapters endpoint page by page, until a page is missing (404), empty or the same as the one before
    async _getChaptersAjaxPaginated(mangaID) {
        const chapters = [];
        for (let page = 1, last = null; ; page++) {
            const uri = this._getChaptersAjaxURL(mangaID);
            uri.searchParams.set(this.chapterAjaxPaginatedParam, page);
            const request = this._createAjaxRequest(uri, null, new URL(mangaID, this.url).href);
            const response = await this._countedFetch(request);
            if (response.status === 404) {
                break;
            }
            if (!response.ok) {
                throw new Error(
                    `Failed to receive content from "${request.url}" (status: ${response.status})`,
                );
            }
            const data = [
                ...this.createDOM(await response.text()).querySelectorAll(this.queryChapters),
            ];
            const href = data.length ? data[data.length - 1].getAttribute('href') : null;
            if (!data.length || href === last) {
                break;
            }
            chapters.push(...data);
            last = href;
        }
        return chapters;
    }

    async _getMangaPage(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        return { request, dom: await this.fetchDOM(request) };
    }

    async _getChapterElements(manga) {
        switch (this.chapterMode) {
            case 'ajax':
                return { elements: await this._getChaptersAjax(manga.id) };
            case 'ajax-paginated':
                return { elements: await this._getChaptersAjaxPaginated(manga.id) };
            case 'admin-ajax':
            case 'admin-ajax-json': {
                const { request, dom } = await this._getMangaPage(manga);
                const id = this._getPostID(dom);
                if (!id) {
                    throw new Error('The page of the manga has no post id for its chapters!');
                }
                const elements =
                    this.chapterMode === 'admin-ajax'
                        ? await this._getChaptersAjaxOld(id, request.url)
                        : await this._getChaptersAjaxJSON(id, request.url);
                return { elements, base: request.url };
            }
        }
        const { request, dom } = await this._getMangaPage(manga);
        let elements = [...dom.querySelectorAll(this.queryChapters)];
        const placeholder = dom.querySelector(this.queryPlaceholder);
        // the page loads its chapters later: the new endpoint, the old one when it fails
        if (this.chapterMode === 'auto' && elements.length === 0 && placeholder) {
            try {
                elements = await this._getChaptersAjax(manga.id);
            } catch (error) {
                console.warn(`The chapters of ${this.label} come from the old endpoint:`, error);
                elements = await this._getChaptersAjaxOld(placeholder.dataset.id, request.url);
            }
        }
        return { elements, base: request.url };
    }

    async _getChapters(manga) {
        const { elements, base } = await this._getChapterElements(manga);
        const known = new Set();
        return elements.reduce((chapters, element) => {
            const href = (element.getAttribute('href') || '').trim();
            // locked (premium) chapters link to "#" until they are bought
            if (!href || href.startsWith('#') || href.startsWith('javascript:')) {
                return chapters;
            }
            const id = this.getRootRelativeOrAbsoluteLink(element, base || this.url);
            if (known.has(id)) {
                return chapters;
            }
            known.add(id);
            if (this.queryChaptersTitleBloat) {
                [...element.querySelectorAll(this.queryChaptersTitleBloat)].forEach((bloat) => {
                    if (bloat.parentElement) {
                        bloat.parentElement.removeChild(bloat);
                    }
                });
            }
            const entry = element.closest('li') || element.parentElement;
            const title =
                (this.queryChaptersTitle &&
                    (element.querySelector(this.queryChaptersTitle) ||
                        (entry && entry.querySelector(this.queryChaptersTitle)))) ||
                element;
            const text = title.textContent;
            chapters.push({
                id,
                title: (manga.title ? text.replace(manga.title, '') : text).trim() || manga.title,
                language: '',
            });
            return chapters;
        }, []);
    }

    async _getPages(chapter) {
        let uri = new URL(chapter.id, this.url);
        let request = new Request(uri, this.requestOptions);
        let dom = await this.fetchDOM(request);
        // the reader shows one image at a time (`#single-pager` picks it): the list style shows all of them
        if (dom.querySelector('#single-pager')) {
            uri.searchParams.set('style', 'list');
            request = new Request(uri, this.requestOptions);
            dom = await this.fetchDOM(request);
        }
        // WP Manga Chapter Protector: the links of the images are encrypted in a script
        const protector = dom.querySelector('#chapter-protector-data');
        if (protector) {
            const images = await this._decryptProtectedImages(protector);
            return images.map((image) =>
                this.createConnectorURI({
                    url: new URL(image, request.url).href,
                    referer: request.url,
                }),
            );
        }
        const data = [...dom.querySelectorAll(this.queryPages)];
        // the notice that WP Manga shows to guests on chapters that need an account
        if (data.length === 0 && dom.querySelector('.content-blocked.login-required')) {
            throw new Error(
                'This chapter needs an account: log in to the website in the browser of the application!',
            );
        }
        const sources = data.map((element) => this._getImageSource(element)).filter(Boolean);
        return sources.map((source) => {
            if (source.includes('data:image')) {
                return source.match(/data:image[^\s'"]*/)[0];
            } else {
                const uri = new URL(source, request.url);
                // HACK: bypass proxy for https://website.net/wp-content/webpc-passthru.php?src=https://website.net/wp-content/uploads/WP-manga/data/manga/chapter/001.jpg&nocache=1?ssl=1
                const canonical = uri.searchParams.get('src');
                if (canonical && /^https?:/.test(canonical)) {
                    uri.href = canonical;
                }
                return this.createConnectorURI({
                    // HACK: bypass 'i0.wp.com' image CDN to ensure original images are loaded directly from host
                    url: uri.href.replace(/\/i\d+\.wp\.com/, ''),
                    referer: request.url,
                });
            }
        });
    }

    // the link of the image of a page, from the first of `imageAttributes` that the element has
    _getImageSource(element) {
        for (const attribute of this.imageAttributes) {
            const value = (element.getAttribute(attribute) || '').trim();
            if (!value) {
                continue;
            }
            if (attribute !== 'srcset') {
                return value;
            }
            // the candidate with the largest width (or density)
            const candidates = value
                .split(',')
                .map((candidate) => candidate.trim().split(/\s+/))
                .filter(([url]) => /^https?:\/\//.test(url));
            if (candidates.length) {
                const size = ([, descriptor]) => parseFloat(descriptor) || 0;
                return candidates.reduce((best, candidate) =>
                    size(candidate) > size(best) ? candidate : best,
                )[0];
            }
        }
        return '';
    }

    /**
     * The links of the images from the script of WP Manga Chapter Protector: `chapter_data` holds them encrypted by
     * CryptoJS (AES with the passphrase `wpmangaprotectornonce`, OpenSSL key derivation) as JSON {"ct", "iv", "s"}.
     */
    async _decryptProtectedImages(protector) {
        const source = protector.getAttribute('src') || '';
        const script = source.startsWith('data:text/javascript;base64,')
            ? bytesToUtf8(base64ToBytes(source.slice(source.indexOf(',') + 1)))
            : protector.textContent;
        const password = (script.match(/wpmangaprotectornonce\s*=\s*'([^']*)'/) || [])[1];
        const encrypted = (script.match(/chapter_data\s*=\s*'([^']*)'/) || [])[1];
        if (password === undefined || !encrypted) {
            throw new Error('The encrypted images of the chapter were not found!');
        }
        const data = JSON.parse(encrypted.replace(/\\\//g, '/'));
        const salt = hexToBytes(data.s);
        const cipher = base64ToBytes(data.ct);
        // the OpenSSL envelope of CryptoJS: "Salted__", the salt, the cipher text
        const envelope = new Uint8Array(16 + cipher.length);
        envelope.set(utf8ToBytes('Salted__'));
        envelope.set(salt, 8);
        envelope.set(cipher, 16);
        let images = JSON.parse(await opensslAesDecrypt(bytesToBase64(envelope), password));
        // the list is JSON in a JSON string
        if (typeof images === 'string') {
            images = JSON.parse(images);
        }
        return images;
    }

    async _handleConnectorURI(payload) {
        /*
         * TODO: only perform requests when from download manager
         * or when from browser for preview and selected chapter matches
         */
        let request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', payload.referer);
        let response = await fetch(request);
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }

    async _getMangaFromURI(uri) {
        const request = new Request(new URL(uri), this.requestOptions);
        const data = await this.fetchDOM(request, this.queryTitleForURI);
        const element = [...data].pop();
        const title = (element.content || element.textContent).trim();
        return new Manga(this, uri, title);
    }
}

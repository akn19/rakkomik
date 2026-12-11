import Manga from './Manga.mjs';
import { isChallengeResponse } from './AntiScraping.mjs';
import { followHub } from './DomainHub.mjs';
import { loadProtobuf } from './Protobuf.mjs';
import { utf8ToBytes, bytesToUtf8, bytesToBase64, base64ToBytes } from './Crypto.mjs';

/**
 * Base class for connector plugins
 */
export default class Connector {
    // TODO: use dependency injection instead of globals for Engine.Storage, Engine.Request
    constructor() {
        this.id = Symbol();
        this.label = '';
        this.tags = [];
        /*
         * READONLY: lock state may used to prevent to many concurrent requests per second
         * do not set directly, use lock() and unlock()
         */
        this.isLocked = false;
        this.initialized = false;
        // the running initialization: callers who ask meanwhile wait for it (see initialize)
        this.initialization = undefined;
        /*
         * Progress of the running update of the manga list (see updateMangas), undefined while idle:
         * the requests that the fetch helpers of this class completed since the update started.
         * READONLY: it follows isUpdating, assign that instead.
         */
        this.updateProgress = undefined;
        // the callbacks of the calls of updateMangas that wait for the running update (see updateMangas)
        this.updateCallbacks = [];
        //
        this.mangaCache = undefined;
        //
        this.existingMangas = [];
        /*
         * initialize the default request options
         * these request options will also be used for download jobs (image/media stream downloads)
         * https://developer.mozilla.org/en-US/docs/Web/API/Request/Request 'init' parameter
         */
        this.requestOptions = {
            method: 'GET',
            mode: 'cors',
            redirect: 'follow',
            // include credentials to apply cookies from browser window: the page is not the origin of the websites, and
            // since Chromium 156 (Electron 45) 'same-origin' leaves the cookies out even without web security
            credentials: 'include',
            headers: new Headers(),
        };
        this.requestOptions.headers.set(
            'accept',
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.9',
        );
    }

    canHandleURI(uri) {
        return this.url === uri.origin;
    }

    /**
     * Whether the manga list is being updated. Assigning it starts (true) or ends (false) the progress of the update.
     */
    get isUpdating() {
        return this.updateProgress !== undefined;
    }

    set isUpdating(value) {
        this.updateProgress = value ? { requests: 0, startedAt: Date.now() } : undefined;
    }

    /**
     *
     */
    get icon() {
        return '/img/connectors/' + this.id;
    }

    /**
     * See: this._initialize()
     * This method can be overwritten by the connector for a specific implementation of the initialization process
     */
    async _initializeConnector() {
        let uri = new URL(this.url);
        let request = new Request(uri.href, this.requestOptions);
        return Engine.Request.fetchUI(request, '', 60000, true); // 60sec is default timeout from fetchUI, and we need images=true for DDOS-GUARD
    }

    async initialize() {
        try {
            if (!this.initialized) {
                // callers who ask while the initialization runs wait for it, instead of starting it again
                if (!this.initialization) {
                    // a website that names its current domain on a page that stays (`this.hub`) is followed there first
                    this.initialization = Promise.resolve(this.hub && followHub(this))
                        .then(() => this._initializeConnector())
                        .finally(() => {
                            this.initialization = undefined;
                        });
                }
                await this.initialization;
                this.initialized = true;
            }
        } catch (error) {
            // only throw when not in offline mode (the error code is in the message, also when it comes through the IPC bridge)
            if (!String((error && error.stack) || error).includes('ERR_INTERNET_DISCONNECTED')) {
                throw error;
            }
        }
    }

    /**
     * Find first manga with title that matches the given pattern (case-insensitive).
     */
    findMatchingManga(pattern) {
        let needle = pattern.toLowerCase();
        return Engine.Storage.loadMangaList(this.id)
            .then((mangas) => {
                return Promise.resolve(
                    mangas.find((manga) => manga.title.toLowerCase().includes(needle)),
                );
            })
            .catch(() => Promise.resolve(undefined));
    }

    /**
     * Update the manga list in the local storage.
     * Callback will be executed after completion and provided with a reference to the manga list (undefined on error).
     */
    updateMangas(callback) {
        if (this.isUpdating) {
            // the running update answers this call as well
            this.updateCallbacks.push(callback);
            return;
        }
        this.isUpdating = true;
        // every caller gets the answer of the update, once
        let callbacks = (this.updateCallbacks = [callback]);
        callback = (error, mangas) => {
            while (callbacks.length) {
                callbacks.shift()(error, mangas);
            }
        };
        this.initialize()
            .then(() => {
                // a connector that fails without calling back (e.g. an async override) ends the update through the catch below
                return this._getMangaList((error, mangas) => {
                    if (error || !mangas || mangas.length === 0) {
                        this.isUpdating = false;
                        callback(error, undefined);
                        return;
                    }
                    // remove duplicates by checking if manga with given ID is first occurance in list
                    let ids = new Set();
                    mangas = mangas.filter((manga) => {
                        if (ids.has(manga.id)) {
                            return false;
                        }
                        ids.add(manga.id);
                        return true;
                    });
                    // sort by title
                    mangas.sort((a, b) => {
                        return a.title.toLowerCase() < b.title.toLowerCase() ? -1 : 1;
                    });

                    this.mangaCache = undefined;
                    Engine.Storage.saveMangaList(this.id, mangas)
                        .then(() => {
                            // NOTE: connector.isUpdating must be set before the callback, because callback receiver relies on it
                            this.isUpdating = false;
                            this.getMangas(callback);
                        })
                        .catch((error) => {
                            // NOTE: connector.isUpdating must be set before the callback, because callback receiver relies on it
                            this.isUpdating = false;
                            console.error(error.message);
                            callback(error, undefined);
                        });
                });
            })
            .catch((error) => {
                // NOTE: connector.isUpdating must be set before the callback, because callback receiver relies on it
                this.isUpdating = false;
                callback(error, undefined);
            });
    }

    /**
     * Get all mangas for the connector.
     * Callback will be executed after completion and provided with a reference to the manga list (undefined on error).
     */
    getMangas(callback) {
        // find all manga titles (sanitized) that are found in the base directory for this connector
        return Engine.Storage.getExistingMangaTitles(this)
            .catch(() => {
                // Ignore manga file reading errors (e.g. root directory not exist)
                return Promise.resolve([]);
            })
            .then((existingMangaTitles) => {
                this.existingMangas = existingMangaTitles;
                // check if manga list is cached
                return this.mangaCache && this.mangaCache.length
                    ? this._getUpdatedMangasFromCache()
                    : this._getUpdatedMangasFromFile();
            })
            .then((mangas) => {
                callback(null, mangas);
                return Promise.resolve(mangas);
            })
            .catch((error) => {
                // TODO: remove log ... ?
                console.warn('getMangas', error);
                callback(error, this.mangaCache);
                return Promise.reject(error);
            });
    }

    /**
     * See: getMangaFromURI(uri)
     * This method can be overwritten by connector implementations.
     */
    async _getMangaFromURI(uri) {
        let id = uri.pathname + uri.search;
        let title =
            'Manga #' +
            id
                .split('')
                .reduce((a, v) => a + (a % 31) + v.charCodeAt(), id.length)
                .toString(16)
                .toUpperCase();
        return new Manga(this, id, title);
    }

    /**
     * Get the manga from the provided resource (URI).
     * @param {URL} uri - ...
     * @returns {Promise<Manga>} - ...
     */
    async getMangaFromURI(uri) {
        /*
         * TODO: try to find title in cached manga list first
         *       => this.getMangas().then( ... )
         */
        await this.initialize();
        return this._getMangaFromURI(uri);
    }

    /**
     *
     */
    _getUpdatedMangasFromCache() {
        if (this.mangaCache) {
            this.mangaCache.forEach((manga) => {
                manga.updateStatus();
            });
        }
        return Promise.resolve(this.mangaCache);
    }

    /**
     *
     */
    _getUpdatedMangasFromFile() {
        // get manga list from the local storage and cache them
        return Engine.Storage.loadMangaList(this.id)
            .then((mangas) => {
                // de-serialize mangas into objects
                this.mangaCache = mangas.map((manga) => {
                    const entry = new Manga(this, manga.id, manga.title);
                    // the date of the last update on the website (milliseconds), for a connector that gives it
                    if (manga.updated) {
                        entry.updated = manga.updated;
                    }
                    return entry;
                });
                return Promise.resolve(this.mangaCache);
            })
            .catch((error) => {
                // TODO: remove log ... ?
                console.warn('_getUpdatedMangasFromFile', error);
                return Promise.resolve(this.mangaCache || []);
            });
    }

    /**
     * Return a promise that will be resolved after the given amount of time in milliseconds
     */
    wait(time) {
        return new Promise((resolve) => {
            setTimeout(resolve, time);
        });
    }

    /**
     * Switch the connector to lock mode.
     * In lock mode the connector may limit concurrent access.
     * The limitation depends on the connector implementation.
     * Returns a key required to unlock the connector (only the owner with the key can unlock the connector)
     * or null if the connector is already locked by a different owner.
     */
    lock() {
        if (this.isLocked) {
            return null;
        }
        this.isLocked = Symbol();
        return this.isLocked;
    }

    /**
     *
     */
    unlock(key) {
        if (this.isLocked === key) {
            this.isLocked = false;
        }
    }

    adLinkDecrypt(element) {
        let uri = new URL(element.href);
        if (
            uri.hostname === 'nofil.net' &&
            element.pathname.includes('safeme') &&
            uri.searchParams.has('url')
        ) {
            element.href = uri.searchParams.get('url');
        }
    }

    /**
     * Helper function to decrypt the protected email within the given DOM element.
     */
    cfMailDecrypt(element) {
        [...element.querySelectorAll('span[data-cfemail]')].forEach((span) => {
            let encrypted = span.getAttribute('data-cfemail'); // span.dataset.cfmail
            if (encrypted) {
                // decrypt mail
                let decrypted = '';
                let key = ('0x' + encrypted.slice(0, 2)) | 0;
                for (let i = 2; i < encrypted.length; i += 2) {
                    decrypted +=
                        '%' +
                        ('0' + (('0x' + encrypted.slice(i, i + 2)) ^ key).toString(16)).slice(-2);
                }
                span.replaceWith(decodeURIComponent(decrypted));
            }
        });
    }
    // TODO: The decryption is outdated and no longer works...
    /*
     * deobfuscateMail($, element) {
     * let parent = element.parent();
     *
     * // Step 1: decode plain mail text
     * parent.find('[data-cfemail]').each((index, node) => {
     * node = $(node);
     * node.html(this._decryptMail(node.data('cfemail')));
     * });
     *
     * // Step 2: decode mail links
     * parent.find('a[href]').each((index, node) => {
     * node = $(node);
     * let match = node.attr('href').match(/^\/cdn-cgi.*?email-protection#?(.*?)$/);
     * if(match) {
     * node.attr('href', match[1] ? 'mailto:' + this._decryptMail(match[1]) : null);
     * }
     * });
     * }
     *
     * _decryptMail(encrypted) {
     * encrypted = typeof encrypted === 'string' ? encrypted : encrypted.toString();
     * let decrypted = encrypted;
     * if(encrypted) {
     * decrypted = '';
     * let key = parseInt(encrypted.substr(0, 2), 16);
     * for (let i = 2; i < encrypted.length; i += 2) {
     * decrypted += String.fromCharCode(parseInt(encrypted.substr(i, 2), 16) ^ key);
     * }
     * }
     * return decrypted;
     * }
     */

    /**
     * [OBSOLETE => use getRootRelativeLink( element, base )]
     * Revert the expansion of relative links regarding the base url,
     * or leave the absolute url if the link seems not to been expanded.
     */
    getRelativeLink(element) {
        if (element.href || element.src) {
            let baseURI = new URL(this.url);
            let refURI = new URL(element.href || element.src);

            // case: element.href => protocol + host expanded to window location (e.g. /sub/page.html => protocol://window/sub/page.html)
            if (refURI.origin === window.location.origin) {
                refURI.hostname = baseURI.hostname;
            }

            /*
             * case: element.href => protocol expanded to window location (e.g. //domain.net/sub/page.html => protocol://domain.net/sub/page.html)
             * HakuNeko uses its own protocol for local hosted application files
             * expansion of hrefs may lead to wrong protocol for external links
             * => use the protocol of the connector's base url
             */
            if (refURI.protocol === window.location.protocol) {
                // a scheme that is not special (the one of the application) cannot be changed by assigning to the URL
                refURI = new URL(baseURI.protocol + refURI.href.slice(refURI.protocol.length));
            }

            // case: element.href => absolute link that contains base url of connector (e.g. http://connector.net/sub/page.html)
            if (refURI.hostname === baseURI.hostname) {
                return refURI.pathname + refURI.search + refURI.hash;
            } else {
                return refURI.href;
            }
        }
    }

    /**
     *
     */
    getAbsolutePath(reference, base) {
        let baseURI;
        switch (true) {
            case base instanceof URL:
                baseURI = base;
                break;
            case typeof base === 'string':
                baseURI = new URL(base);
                break;
            default:
                throw new Error('Failed to extract relative link (parameter "base" is invalid)!');
        }

        let refURI;
        switch (true) {
            case reference instanceof URL:
                refURI = reference;
                break;
            case typeof reference === 'string':
                refURI = new URL(reference, baseURI.href);
                break;
            case reference && reference['src'] !== undefined:
                refURI = new URL(reference.getAttribute('src'), baseURI.href);
                break;
            case reference && reference['href'] !== undefined:
                refURI = new URL(reference.getAttribute('href'), baseURI.href);
                break;
            default:
                throw new Error(
                    'Failed to extract relative link (parameter "reference" is invalid)!',
                );
        }

        return refURI.href;
    }

    /**
     *
     */
    getRootRelativeOrAbsoluteLink(reference, base) {
        let uri = new URL(this.getAbsolutePath(reference, base));
        if (uri.hostname === new URL(base).hostname) {
            // same domain => return only path
            return uri.pathname + uri.search + uri.hash;
        } else {
            // cross domain => return absolute link
            return uri.href;
        }
    }

    /**
     * Create DOM (HTML element) from the given content.
     * Image tags can be replaced with source tags to prevent the 'src' attribute from loading its content (save bandwith, improve performance).
     * Atributes from iframe tags (espacially 'src') can be removed to prevent it from loading its content (save bandwith, improve performance).
     * NOTE: When loading content into DOM, all links without a full qualified domain name will be expanded using the hostname of this app
     *       => do not forget to remove this prefix from the links!
     */
    createDOM(content, replaceImageTags, clearIframettributes) {
        replaceImageTags = replaceImageTags !== undefined ? replaceImageTags : true;
        clearIframettributes = clearIframettributes !== undefined ? clearIframettributes : true;
        if (replaceImageTags) {
            content = content.replace(/<img/g, '<source');
            content = content.replace(/<\/img/g, '</source');
            content = content.replace(/<use/g, '<source');
            content = content.replace(/<\/use/g, '</source');
        }
        if (clearIframettributes) {
            content = content.replace(/<iframe[^<]*?>/g, '<iframe>');
        }
        let dom = document.createElement('html');
        dom.innerHTML = content;
        return dom;
    }

    /**
     * Same as fetch(), but the completed request counts for the progress of a running update.
     * The fetch helpers below use it; connectors that call fetch() themselves are not counted.
     */
    async _countedFetch(request) {
        try {
            return await fetch(request);
        } finally {
            if (this.updateProgress) {
                this.updateProgress.requests++;
            }
        }
    }

    /**
     * Get the content for the given Request
     * and get all elements matching the given CSS selector.
     */
    async fetchDOM(request, selector, retries, encoding) {
        retries = retries || 0;
        if (typeof request === 'string') {
            request = new Request(request, this.requestOptions);
        }
        // TODO: check if this will affect (replace) the input parameter?
        if (request instanceof URL) {
            request = new Request(request.href, this.requestOptions);
        }
        const response = await this._countedFetch(request.clone());
        if (response.status >= 500 && retries > 0) {
            await this.wait(2500);
            return this.fetchDOM(request, selector, retries - 1, encoding);
        }
        // fetch() already tried to complete the interstitial in a hidden window (AntiScraping.mjs)
        if (isChallengeResponse(response)) {
            throw new Error(
                `The anti-bot check of "${new URL(request.url).origin}" could not be completed (status: ${response.status})`,
            );
        }
        const content = response.headers.get('content-type');
        if (response.status === 200 || (content && content.includes('text/html'))) {
            const data = await response.arrayBuffer();
            const dom = this.createDOM(new TextDecoder(encoding || 'utf8').decode(data));
            return Promise.resolve(!selector ? dom : [...dom.querySelectorAll(selector)]);
        }
        throw new Error(
            `Failed to receive content from "${request.url}" (type: ${content}, status: ${response.status}) - ${response.statusText}`,
        );
    }

    /**
     *
     */
    fetchJSON(request, retries) {
        retries = retries || 0;
        if (typeof request === 'string') {
            request = new Request(request, this.requestOptions);
        }
        // TODO: check if this will affect (replace) the input parameter?
        if (request instanceof URL) {
            request = new Request(request.href, this.requestOptions);
        }
        // send a copy: a request with a body can be sent once, but it may have to be sent again
        return this._countedFetch(request.clone()).then((response) => {
            if (response.status >= 500 && retries > 0) {
                return this.wait(5000).then(() => this.fetchJSON(request, retries - 1));
            }
            if (response.status === 200) {
                return response.json();
            }
            throw new Error(
                `Failed to receive content from "${request.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        });
    }

    fetchGraphQL(request, operationName, query, variables) {
        if (typeof request === 'string') {
            request = new URL(request);
        }

        const graphQLRequest = new Request(request.href ? request.href : request.url, {
            ...this.requestOptions,
            method: 'POST',
            body: JSON.stringify({
                operationName,
                query,
                variables,
            }),
        });
        graphQLRequest.headers.set('content-type', 'application/json');

        return this.fetchJSON(graphQLRequest).then((data) => {
            if (data.errors) {
                throw new Error(
                    this.label + ' errors: ' + data.errors.map((error) => error.message).join('\n'),
                );
            }
            if (!data.data) {
                throw new Error(this.label + ': No data available!');
            }
            return data.data;
        });
    }

    async fetchRegex(request, regex) {
        if (!(regex && regex.global)) {
            throw new Error('The provided RegExp must contain the global "g" modifier!');
        }
        let response = await this._countedFetch(request);
        let data = await response.text();
        let result = [];
        let match = undefined;
        // eslint-disable-next-line no-cond-assign
        while ((match = regex.exec(data))) {
            result.push(match[1]);
            // a match without characters does not move on by itself
            if (match[0] === '') {
                regex.lastIndex++;
            }
        }
        return result;
    }

    /**
     *
     */
    /*
     * // https://developer.mozilla.org/en-US/docs/Web/API/XPathResult#Constants
     * fetchXPATH( request, xpath, resultType, retries ) {
     * return fetch( request )
     * .then( response => response.text() )
     * .then( data => {
     * let dom = this.createDOM( data );
     * let result = document.evaluate( xpath, dom, null, resultType, null);
     * if( result.resultType > 3 ) {
     * // transform iterator into array
     * }
     * return Promise.resolve( result );
     * } )
     * }
     *
     * let request = new Request( this.url + manga.id, this.requestOptions );
     * this.fetchXPATH( request, '//div[@id="tomos"]/div[@id="tomo"]/a', XPathResult.ORDERED_NODE_ITERATOR_TYPE )
     * .then( data => {
     * console.log( data.iterateNext(); );
     * callback( null, [] );
     * } )
     * .catch( error => {
     * console.error( error, manga );
     * callback( error, undefined );
     * } );
     */

    async fetchPROTO(request, protoTypes, rootType) {
        let protobuf = await loadProtobuf();
        let Root = (await protobuf.load(protoTypes)).lookupType(rootType);
        let response = await this._countedFetch(request);
        let data = await response.arrayBuffer();
        data = Root.decode(new Uint8Array(data));
        return Root.toObject(data);
    }

    /**
     *
     */
    createConnectorURI(payload) {
        let data = JSON.stringify(payload);
        let encoded = bytesToBase64(utf8ToBytes(data));
        let uri = new URL('connector://' + this.id);
        uri.searchParams.set('payload', encoded);
        return uri.href;
    }

    /**
     * [DEPRECATED] Use _getMangas() instead
     * Callback based method to get all mangas from a website.
     * Older connector implementations are implementing/overriding this method.
     * @param callback
     */
    async _getMangaList(callback) {
        // default implementation => forward compatibility to new interface method
        try {
            // TODO: this.initialize()
            let mangas = await this._getMangas();
            callback(null, mangas);
        } catch (error) {
            console.error(error, this);
            callback(error, undefined);
        }
    }

    /**
     * [DEPRECATED] Use _getChapters() instead
     * Callback based method to get all chapters from a website.
     * Older connector implementations are implementing/overriding this method.
     * @param manga
     * @param callback
     */
    async _getChapterList(manga, callback) {
        // default implementation => forward compatibility to new interface method
        try {
            // TODO: this.initialize()
            let chapters = await this._getChapters(manga);
            callback(null, chapters);
        } catch (error) {
            console.error(error, manga);
            callback(error, undefined);
        }
    }

    /**
     * [DEPRECATED] Use _getPages() instead
     * Callback based method to get all images from a website.
     * Older connector implementations are implementing/overriding this method.
     * @param manga
     * @param chapter
     * @param callback
     */
    async _getPageList(manga, chapter, callback) {
        // default implementation => forward compatibility to new interface method
        try {
            // TODO: this.initialize()
            let pages = await this._getPages(chapter);
            callback(null, pages);
        } catch (error) {
            console.error(error, chapter);
            callback(error, undefined);
        }
    }

    /**
     * Method to get all mangas from a website.
     * New connector implementations must implementing/overriding this method.
     * @returns {Manga[]} - A list of mangas
     */
    async _getMangas() {
        throw new Error('Not implemented!');
    }

    /**
     * Method to get all chapters from a website.
     * New connector implementations must implementing/overriding this method.
     * @param {Object} manga - The manga for which the chapters shall be fetched
     * @param {string} manga.id - Unique identifier of the manga that implies the resource (URI) to get the chapters from
     * @returns {Chapter[]} - A list of chapters
     */
    // eslint-disable-next-line no-unused-vars
    async _getChapters(manga) {
        throw new Error('Not implemented!');
    }

    /**
     * Method to get all pages from a website.
     * New connector implementations must implementing/overriding this method.
     * @param {Object} chapter - The chapter for which the media shall be fetched
     * @param {string} chapter.id - Unique identifier of the chapter that implies the resource (URI) to get the media from
     * @returns {Promise<(string[]|Object)>} - A list of image links (USVString) or a media type
     */
    // eslint-disable-next-line no-unused-vars
    async _getPages(chapter) {
        throw new Error('Not implemented!');
    }

    /**
     *
     */
    handleConnectorURI(uri) {
        let encoded = uri.searchParams.get('payload');
        let data = bytesToUtf8(base64ToBytes(encoded));
        let payload = JSON.parse(data);
        return this._handleConnectorURI(payload);
    }

    /**
     * Return a promise that resolves with a mime typed buffer on succes,
     * or a promise that rejects with an error.
     */
    async _handleConnectorURI(payload) {
        /*
         * TODO: only perform requests when from download manager
         * or when from browser for preview and selected chapter matches
         */
        let request = new Request(payload, this.requestOptions);
        let response = await fetch(request);
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }

    /**
     * Protected helper function to convert a Blob to a MimeTypedBuffer
     * https://github.com/electron/electron/blob/master/docs/api/protocol.md#protocolregisterbufferprotocolscheme-handler-completion
     */
    async _blobToBuffer(blob) {
        return {
            mimeType: blob.type,
            data: new Uint8Array(await blob.arrayBuffer()),
        };
    }

    /**
     * Apply the real mime type to the MimeTypedBuffer (based on file signature).
     */
    _applyRealMime(data) {
        // WEBP [52 49 46 46 . . . . 57 45 42 50]
        if (
            data.mimeType !== 'image/webp' &&
            data.data[8] === 0x57 &&
            data.data[9] === 0x45 &&
            data.data[10] === 0x42 &&
            data.data[11] === 0x50
        ) {
            console.warn(
                'Provided mime type "' +
                    data.mimeType +
                    '" does not match the file signature and was replaced by "image/webp"!',
            );
            data.mimeType = 'image/webp';
            return;
        }
        // JPEG [FF D8 FF]
        if (
            data.mimeType !== 'image/jpeg' &&
            data.data[0] === 0xff &&
            data.data[1] === 0xd8 &&
            data.data[2] === 0xff
        ) {
            console.warn(
                'Provided mime type "' +
                    data.mimeType +
                    '" does not match the file signature and was replaced by "image/jpeg"!',
            );
            data.mimeType = 'image/jpeg';
            return;
        }
        // PNG [. 50 4E 47]
        if (
            data.mimeType !== 'image/png' &&
            data.data[1] === 0x50 &&
            data.data[2] === 0x4e &&
            data.data[3] === 0x47
        ) {
            console.warn(
                'Provided mime type "' +
                    data.mimeType +
                    '" does not match the file signature and was replaced by "image/png"!',
            );
            data.mimeType = 'image/png';
            return;
        }
        // GIF [47 49 46]
        if (
            data.mimeType !== 'image/gif' &&
            data.data[0] === 0x47 &&
            data.data[1] === 0x49 &&
            data.data[2] === 0x46
        ) {
            console.warn(
                'Provided mime type "' +
                    data.mimeType +
                    '" does not match the file signature and was replaced by "image/gif"!',
            );
            data.mimeType = 'image/gif';
            return;
        }
        // BMP [42 4D]
        if (data.mimeType !== 'image/bmp' && data.data[0] === 0x42 && data.data[1] === 0x4d) {
            console.warn(
                'Provided mime type "' +
                    data.mimeType +
                    '" does not match the file signature and was replaced by "image/bmp"!',
            );
            data.mimeType = 'image/bmp';
            return;
        }
    }

    getFormatRegex() {
        return {
            chapterRegex:
                /\s*(?:^|ch\.?|ep\.?|chapter|chapitre|Bölüm|Chap|Chương|ตอนที่|Kapitel|Capitolo|Rozdział|Глава|Cap[ií]tulo|cap|[ée]pisode|Page|N[゜°]|DAY|#)\s?:?\s*([\d.?\-?v?]+)(?:\s|:|$)+/i, // $ not working in character groups => [\s\:$]+ does not work
            volumeRegex: /\s*(?:vol\.?|volume|Sezon|Том|Band|Cilt|tome)\s*(\d+)/i,
        };
    }
}

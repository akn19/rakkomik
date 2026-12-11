import Connector from '../../engine/Connector.mjs';
import Manga from '../../engine/Manga.mjs';

/*
 * WEBTOON (webtoons.com) follows the Webtoons.com extension of Keiyoushi (src/all/webtoons of keiyoushi/extensions-source,
 * 2026-12): the episodes of a title come from the API of the mobile website in one request, the pages from the
 * `#_imageList` of the viewer, and the cookies say that the age and the consent were confirmed. A viewer without that list
 * (motion toons, translations) is read in a window, as before. Websites of the same make on another host (DongMan Manhua)
 * keep the pages of their own list.
 */

const WEBTOONS = 'https://www.webtoons.com';
const MOBILE = 'https://m.webtoons.com';

// the language of the website as the address names it, as the API names it, and as the cookie `locale` names it
const LANGUAGES = {
    zh: { code: 'zh-hant', locale: 'zh_TW' },
    'zh-hant': { code: 'zh-hant', locale: 'zh_TW' },
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

/**
 * The text of a title of the API, whose characters may be HTML entities (`&amp;`, `&#39;`, ...).
 */
export function unescapeEntities(text) {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
        if (name[0] === '#') {
            const code =
                name[1] === 'x' || name[1] === 'X'
                    ? parseInt(name.slice(2), 16)
                    : parseInt(name.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
        }
        return ENTITIES[name.toLowerCase()] ?? entity;
    });
}

export default class LineWebtoon extends Connector {
    constructor() {
        super();
        super.id = undefined;
        super.label = undefined;
        this.tags = [];
        this.url = undefined;
        this.baseURL = 'https://www.webtoons.com';
        this.requestOptions.headers.set('x-referer', this.baseURL);
        this.requestOptions.headers.set('x-cookie', 'needCCPA=false; pagGDPR=true');

        this.config = {
            throttle: {
                label: 'Throttle Requests [ms]',
                description:
                    'Enter the timespan in [ms] to delay consecuitive HTTP requests.\nThe website may reject to many consecuitive requests',
                input: 'numeric',
                min: 250,
                max: 5000,
                value: 750,
            },
        };
    }

    get icon() {
        return '/img/connectors/linewebtoon';
    }

    // the episode API and the list of images of the viewer are the ones of webtoons.com
    get _isWebtoons() {
        return this.baseURL === WEBTOONS;
    }

    get _language() {
        const path = new URL(this.url).pathname.split('/').filter(Boolean)[0] || 'en';
        return LANGUAGES[path] || { code: path, locale: path };
    }

    /**
     * A request with the cookies of a visitor who confirmed the age and the consent (webtoons.com), and the given referrer.
     */
    _request(url, referer) {
        const request = new Request(url, this.requestOptions);
        if (this._isWebtoons) {
            request.headers.set(
                'x-cookie',
                `ageGatePass=true; locale=${this._language.locale}; needGDPR=false; needCCPA=false; pagGDPR=true`,
            );
        }
        if (referer) {
            request.headers.set('x-referer', referer);
        }
        return request;
    }

    async _getMangaFromURI(uri) {
        await this.wait(this.config.throttle.value);
        let request = this._request(uri);
        let data = await this.fetchDOM(request, 'head meta[property="og:title"]');
        let id = uri.pathname + uri.search;
        let title = data[0].content.trim();
        return new Manga(this, id, title);
    }

    async _getMangas() {
        let msg =
            'This website does not provide a manga list, please copy and paste the URL containing the chapters directly from your browser into HakuNeko.';
        throw new Error(msg);
    }

    async _getChapterListPage(uri) {
        let request = new Request(uri, this.requestOptions);
        await this.wait(this.config.throttle.value);
        let data = await this.fetchDOM(request, 'div.detail_body div.detail_lst ul li > a');
        return data.map((element) => {
            let chapter = element.querySelector('span.tx');
            let title = chapter ? chapter.textContent.trim() + ' - ' : '';
            title += element.querySelector('span.subj span').textContent.trim();
            return {
                id: this.getRootRelativeOrAbsoluteLink(
                    /'/.test(element.href) ? element.href.match(/'([^']+)'/)[1] : element,
                    this.baseURL,
                ),
                title: title,
                language: '',
            };
        });
    }

    /**
     * The episodes of a title from the API of the mobile website, the newest first (Keiyoushi: fetchChapterList).
     */
    async _getEpisodes(manga) {
        const address = new URL(manga.id, this.baseURL);
        const titleNo = address.searchParams.get('title_no') || address.searchParams.get('titleNo');
        if (!titleNo) {
            throw new Error(`The address "${manga.id}" names no title of ${this.label}!`);
        }
        const path = address.pathname.split('/').filter(Boolean);
        // the addresses of the old pattern: /episodeList?titleNo=1049 and /challenge/episodeList?titleNo=304446
        const canvas = path[0] === 'challenge' || path[1] === 'canvas';
        const uri = new URL(`/api/v1/${canvas ? 'canvas' : 'webtoon'}/${titleNo}/episodes`, MOBILE);
        uri.searchParams.set('pageSize', 99999);
        if (canvas) {
            uri.searchParams.set('readingLanguageCode', this._language.code);
        }
        await this.wait(this.config.throttle.value);
        const { result } = await this.fetchJSON(this._request(uri, MOBILE + '/'), 2);
        return result.episodeList
            .map(({ episodeNo, episodeTitle, viewerLink }) => ({
                id: this.getRootRelativeOrAbsoluteLink(viewerLink, this.baseURL),
                // as the list of the website shows it ("#494 - EPISODE 491"): the files of downloaded episodes keep their names
                title: `#${episodeNo} - ${unescapeEntities(episodeTitle).trim()}`,
                language: '',
            }))
            .reverse();
    }

    async _getChapterList(manga, callback) {
        if (this._isWebtoons) {
            try {
                callback(null, await this._getEpisodes(manga));
            } catch (error) {
                console.error(error, manga);
                callback(error, undefined);
            }
            return;
        }
        try {
            let chapterList = [];
            let uri = new URL(manga.id, this.baseURL);
            for (let page = 1; page < 999; page++) {
                uri.searchParams.set('page', page);
                let chapters = await this._getChapterListPage(uri);
                if (
                    chapters.length > 0 &&
                    (chapterList.length === 0 ||
                        chapters[chapters.length - 1].id !== chapterList[chapterList.length - 1].id)
                ) {
                    chapterList.push(...chapters);
                } else {
                    break;
                }
            }
            callback(null, chapterList);
        } catch (error) {
            console.error(error, manga);
            callback(error, undefined);
        }
    }

    /**
     * The images of a viewer of webtoons.com, from its page (Keiyoushi: getPageList); none for a viewer that has no list of
     * images (motion toons, translations), which is read in a window.
     */
    async _getImages(chapter) {
        await this.wait(this.config.throttle.value);
        const request = this._request(new URL(chapter.id, this.baseURL), this.baseURL + '/');
        // the images of a page are `source` elements for a connector (see Connector.createDOM)
        const images = await this.fetchDOM(request, 'div#_imageList > source[data-url]');
        return images.map((image) => new URL(image.dataset.url, this.baseURL).href);
    }

    async _getPageList(manga, chapter, callback) {
        if (this._isWebtoons) {
            try {
                const images = await this._getImages(chapter);
                if (images.length > 0) {
                    callback(
                        null,
                        images.map((image) => this.createConnectorURI(image)),
                    );
                    return;
                }
            } catch (error) {
                console.error(error, chapter);
                callback(error, undefined);
                return;
            }
        }
        try {
            // https://www.webtoons.com/id/horror/guidao/prolog/viewer?title_no=874&episode_no=1
            let script = `
                new Promise(async resolve => {

                    // Process motion webtoon
                    if(document.querySelector('div#ozViewer div.oz-pages')) {
                        let templateURLs = window.__motiontoonViewerState__.motiontoonParam.pathRuleParam;
                        let uri = window.__motiontoonViewerState__.motiontoonParam.viewerOptions.documentURL;
                        let response = await fetch(uri);
                        let data = await response.json();
                        for(let page of data.pages) {
                            console.log('PAGE:', page.id);
                            for(let layer of page.layers) {
                                let layerAsset = layer.asset.split('/');
                                let layerAssetFile = data.assets[layerAsset[0]][layerAsset[1]];
                                let layerAssetExtension = layerAssetFile.split('.').pop();
                                if(layer.type === 'image') {
                                    layer.asset = templateURLs['image'][layerAssetExtension].replace('{=filename}', layerAssetFile);
                                }
                                console.log('  LAYER:', layer.type, '=>', layer.asset);
                                for(let keyframe in layer.effects) {
                                    let effect = layer.effects[keyframe]['sprite'];
                                    if(effect && effect.type === 'sprite') {
                                        let effectAsset = effect.asset.split('/');
                                        let effectAssetFile = data.assets[effectAsset[0]][effectAsset[1]];
                                        let effectAssetExtension = effectAssetFile.split('.').pop();
                                        effect.asset = templateURLs['image'][effectAssetExtension].replace('{=filename}', effectAssetFile);
                                        console.log('    EFFECT:', effect.type, '=>', effect.asset);
                                        for(let index in effect.collection) {
                                            let collectionAsset = effect.collection[index].split('/');
                                            let collectionAssetFile = data.assets[collectionAsset[0]][collectionAsset[1]];
                                            let collectionAssetExtension = collectionAssetFile.split('.').pop();
                                            effect.collection[index] = templateURLs['image'][collectionAssetExtension].replace('{=filename}', collectionAssetFile);
                                            console.log('      COLLECTION:', index, '=>', effect.collection[index]);
                                        }
                                    }
                                }
                            }
                        }
                        resolve(data.pages);
                        return;
                    }

                    // Process soft-sub webtoon
                    if(${this.id === 'linewebtoon-translate'}) {
                        let pages = [...document.querySelectorAll('div.viewer div.viewer_lst div.viewer_img div.img_info')].map(page => {
                            let cover = page.querySelector('img');
                            return {
                                background: {
                                    image: cover.src
                                },
                                layers: [...page.querySelectorAll('span.ly_img_text')].map(layer => {
                                    let image = layer.querySelector('img');
                                    return {
                                        type: 'image|text',
                                        asset: image.src,
                                        top: parseInt(layer.style.top),
                                        left: parseInt(layer.style.left),
                                        effects: {}
                                    };
                                })
                            };
                        });
                        resolve(pages);
                        return;
                    }

                    // Process hard-sub webtoon (default)
                    {
                        let images = [...document.querySelectorAll('div.viewer div.viewer_lst div.viewer_img img[data-url]')];
                        let links = images.map(element => new URL(element.dataset.url, window.location).href);
                        resolve(links);
                    }
                });
            `;
            let request = this._request(this.baseURL + chapter.id);
            // NOTE: `engine/Request.mjs` injects a server cookie to prevent client side age confirmation which is checked on the website

            await this.wait(this.config.throttle.value);

            let data = await Engine.Request.fetchUI(request, script);
            let pageList = data.map((payload) => this.createConnectorURI(payload));
            callback(null, pageList);
        } catch (error) {
            console.error(error, chapter);
            callback(error, undefined);
        }
    }

    async _handleConnectorURI(payload) {
        /*
         * TODO: only perform requests when from download manager
         * or when from browser for preview and selected chapter matches
         */
        if (typeof payload === 'string') {
            let uri = new URL(payload);
            uri.searchParams.delete('type');
            await this.wait(this.config.throttle.value);

            let request = new Request(uri, this.requestOptions);
            let response = await fetch(request);
            let data = await response.blob();
            return this._blobToBuffer(data);
        } else {
            let canvas = document.createElement('canvas');
            canvas.width = payload.width;
            canvas.height = payload.height;
            let ctx = canvas.getContext('2d');
            if (payload.background.image) {
                await this.wait(this.config.throttle.value);

                let image = await this._loadImage(payload.background.image);
                canvas.width = image.width;
                canvas.height = image.height;
                ctx.drawImage(image, 0, 0);
            }
            if (payload.background.color) {
                ctx.fillStyle = payload.background.color;
                ctx.fillRect(0, 0, canvas.width, canvas.height);
            }
            for (let layer of payload.layers) {
                let type = layer.type.split('|');
                if (type[0] === 'image') {
                    await this.wait(this.config.throttle.value);

                    let image = await this._loadImage(layer.asset);
                    if (type[1] === 'text') {
                        this._adjustTextLayerVisibility(layer, image, canvas);
                    }
                    // TODO: process layer.keyframes in case top/left/width/height is animated?
                    ctx.drawImage(
                        image,
                        layer.left,
                        layer.top,
                        layer.width || image.width,
                        layer.height || image.height,
                    );
                }
                // TODO: process layer.effects?
            }
            let data = await this._canvasToBlob(canvas);
            return this._blobToBuffer(data);
        }
    }

    async _loadImage(url) {
        return new Promise((resolve, reject) => {
            let uri = new URL(url);
            uri.searchParams.delete('type');
            let image = new Image();
            image.onload = () => resolve(image);
            image.onerror = (error) => reject(error);
            image.src = uri.href;
        });
    }

    async _adjustTextLayerVisibility(layer, text, canvas) {
        if (text.height > canvas.height) {
            layer.top = 0;
            layer.height = canvas.height;
            layer.width = parseInt((layer.width * canvas.height) / text.height);
        } else {
            if (layer.top + text.height > canvas.height) {
                layer.top = canvas.height - text.height;
            }
            if (layer.top < 0) {
                layer.top = 0;
            }
        }
        if (text.width > canvas.width) {
            layer.left = 0;
            layer.width = canvas.width;
            layer.height = parseInt((layer.height * canvas.width) / text.width);
        } else {
            if (layer.left + text.width > canvas.width) {
                layer.left = canvas.width - text.width;
            }
            if (layer.left < 0) {
                layer.left = 0;
            }
        }
    }

    async _canvasToBlob(canvas) {
        return new Promise((resolve) => {
            canvas.toBlob(
                (data) => {
                    resolve(data);
                },
                Engine.Settings.recompressionFormat.value,
                parseFloat(Engine.Settings.recompressionQuality.value) / 100,
            );
        });
    }
}

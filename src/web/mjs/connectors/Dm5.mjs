import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/**
 * The script that a "packed" script (`eval(function(p,a,c,k,e,d){...}('...',62,n,'...'.split('|'),0,{}))`) runs,
 * without running it: its words are numbers in base `a` that point into the dictionary `k`.
 */
export function unpack(packed) {
    const match = packed.match(/}\('(.*)',\s*(\d+),\s*(\d+),\s*'(.*?)'\.split\('\|'\)/s);
    if (!match) {
        return packed;
    }
    const base = parseInt(match[2]);
    const words = match[4].split('|');
    const encode = (number) =>
        (number < base ? '' : encode(Math.floor(number / base))) +
        (number % base > 35
            ? String.fromCharCode((number % base) + 29)
            : (number % base).toString(36));
    const dictionary = {};
    for (let count = parseInt(match[3]); count--;) {
        dictionary[encode(count)] = words[count] || encode(count);
    }
    const payload = match[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
    return payload.replace(/\b\w+\b/g, (word) =>
        Object.prototype.hasOwnProperty.call(dictionary, word) ? dictionary[word] : word,
    );
}

/*
 * DM5, as the dm5 theme of Keiyoushi (lib-multisrc/dm5, src/zh/dm5) reads it, without a window: the list from the
 * pages of /manhua-list-p<n>/, the chapters from the page of the manga, and the images either straight from the page
 * of the chapter (webtoons) or one by one from its chapterfun.ashx, a packed script that names the address of the image.
 * The image host checks that the full address of the chapter is the referrer.
 */
export default class Dm5 extends Connector {
    constructor() {
        super();
        super.id = 'dm5';
        super.label = 'DM5 漫画';
        this.tags = ['manga', 'webtoon', 'chinese'];
        this.url = 'https://www.dm5.com';
        this.path = '/manhua-list-p%PAGE%/';
        this.requestOptions.headers.set('x-cookie', 'isAdult=1');
        // some mangas are blocked without it (Keiyoushi)
        this.requestOptions.headers.set('accept-language', 'zh-TW');

        this.queryMangas = 'ul.mh-list > li > div.mh-item h2.title > a';
        this.queryMangaTitle = 'div.banner_detail_form div.info p.title';
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:www\.|m\.)?dm5\.(?:com|cn)$/.test(uri.origin);
    }

    async _getMangas() {
        const mangaList = [];
        // a few pages at a time, until the first empty one
        for (let first = 1, run = true; run; first += 4) {
            const pages = await inParallel(
                pagesFrom(first, first + 3),
                (page) => this._getMangasFromPage(page),
                {
                    concurrency: 4,
                    perSecond: 4,
                    wait: (ms) => this.wait(ms),
                },
            );
            for (const mangas of pages) {
                if (!mangas.length) {
                    run = false;
                    break;
                }
                mangaList.push(...mangas);
            }
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        const uri = new URL(this.path.replace('%PAGE%', page), this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, this.queryMangas);
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: (element.text || element.title).trim(),
            };
        });
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        // a manga that has to be confirmed on the website first
        const warning = dom.querySelector('.warning-bar');
        if (warning) {
            throw new Error(warning.textContent.trim());
        }
        const lists = [...dom.querySelectorAll('div#chapterlistload > ul')];
        const chapters = lists.flatMap((list) =>
            [...list.querySelectorAll('li > a')].map((element) => {
                const title = element.querySelector('p.title') || element;
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: (title.textContent || element.title)
                        .replace(/（[0-9]+P）/gim, '')
                        .replace(manga.title, '')
                        .trim(),
                };
            }),
        );
        // the list of a manga is sometimes in ascending order (Keiyoushi)
        const order = dom.querySelector('div.detail-list-title a.order');
        return order && order.textContent.trim() === '正序' ? chapters.reverse() : chapters;
    }

    async _getPages(chapter) {
        const response = await fetch(
            new Request(new URL(chapter.id, this.url), this.requestOptions),
        );
        const html = await response.text();
        const chapterURL = response.url;
        const variable = (name) => {
            const match = html.match(new RegExp(`var ${name}\\s*=\\s*"?([^";]*)"?;`));
            return match ? match[1].trim() : '';
        };
        const dom = this.createDOM(html);
        if (!/DM5_VIEWSIGN_DT/.test(html)) {
            const reason = dom.querySelector('div.view-pay-form p.subtitle');
            throw new Error(
                reason ? reason.textContent.trim() : 'This chapter cannot be read for free!',
            );
        }
        // a webtoon has all its images on the page
        const images = [...dom.querySelectorAll('div#barChapter > source.load-src')]
            .map((image) => image.dataset.src)
            .filter(Boolean);
        if (images.length) {
            return images.map((image) =>
                this.createConnectorURI({ image: new URL(image, chapterURL).href, chapterURL }),
            );
        }
        const cid = variable('DM5_CID');
        const script = new URL(chapterURL);
        script.pathname = script.pathname.replace(/\/?$/, '/chapterfun.ashx');
        script.search = new URLSearchParams({
            cid,
            page: '',
            key: '',
            language: '1',
            gtk: '6',
            _cid: cid,
            _mid: variable('DM5_MID'),
            _dt: variable('DM5_VIEWSIGN_DT'),
            _sign: variable('DM5_VIEWSIGN'),
        }).toString();
        return pagesFrom(1, parseInt(variable('DM5_IMAGE_COUNT')) || 0).map((page) => {
            script.searchParams.set('page', page);
            return this.createConnectorURI({ script: script.href, chapterURL });
        });
    }

    // the address of the image of a page, from the packed script of chapterfun.ashx
    async _getImageURL(payload) {
        const request = new Request(payload.script, this.requestOptions);
        request.headers.set('x-referer', payload.chapterURL);
        const script = unpack(await (await fetch(request)).text());
        // the first image of `pvalue`, after `pix` and before the query that the script adds to every image
        const part = (regex) => (script.match(regex) || ['', ''])[1];
        return (
            part(/var pix=["']([^"']*)/) +
            part(/var pvalue=\[["']([^"']*)/) +
            part(/pix\+pvalue\[i\]\+["']([^"']*)/)
        );
    }

    async _handleConnectorURI(payload) {
        const image = payload.image || (await this._getImageURL(payload));
        const request = new Request(image, this.requestOptions);
        request.headers.set('x-referer', payload.chapterURL);
        const response = await fetch(request);
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }

    // a manga, or a chapter whose page links back to its manga (Keiyoushi)
    async _getMangaFromURI(uri) {
        const url = new URL(uri.pathname, this.url);
        let dom = await this.fetchDOM(new Request(url, this.requestOptions));
        let id = url.pathname;
        if (!dom.querySelector(this.queryMangaTitle)) {
            const back = dom.querySelector('a.back');
            id = new URL(back.getAttribute('href'), url).pathname;
            dom = await this.fetchDOM(new Request(new URL(id, this.url), this.requestOptions));
        }
        const title = dom.querySelector(this.queryMangaTitle);
        title.querySelectorAll('span').forEach((elem) => elem.remove());
        return new Manga(this, id, title.textContent.trim());
    }
}

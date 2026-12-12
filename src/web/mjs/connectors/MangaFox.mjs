import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';
import { sha256Bytes, bytesToHex } from '../engine/Crypto.mjs';

/**
 * The website as the extension of Keiyoushi reads it: the directory (/directory/<page>.html) lists the series, the page
 * of a series its chapters, and the mobile website shows all the images of a chapter on one page
 * (m.fanfox.net/roll_manga/..., with the cookie `readway=2`), no script of the reader needed. A subclass for another
 * website of the same kind (MangaHere) reads the images from the desktop reader as before.
 */
export default class MangaFox extends Connector {
    constructor() {
        super();
        super.id = 'mangafox';
        super.label = 'MangaFox';
        this.tags = ['manga', 'english'];
        this.url = 'https://fanfox.net';
        this.requestOptions.headers.set('x-cookie', 'isAdult=1');
        // the mobile website, which shows all the images of a chapter on one page
        this.mobileURL = 'https://m.fanfox.net';

        // the desktop reader (see _getPagesFromReader) uses chapterfun.ashx instead of chapter_bar.js as in MangaHere
        this.scriptSource = 'chapterfun.ashx';

        //ads pictures SHA256 hashes to remove from the pages list
        this.adsHashes = ['7dbfad65d99112b79a3e344b665dbcdea09c5dcfa0e70b6cc057aa4b3565abbb'];
    }

    get script() {
        return `
            new Promise(resolve => {
                if(isbarchpater) {
                    // webtoon (all images on a single page)
                    resolve(newImgs.map(image => new URL(image, window.location.href).href));
                } else {
                    // manga (one image per page)
                    let promises = [...(new Array(imagecount)).keys()].map(p => {
                        return Promise.resolve()
                        .then(() => {
                            return {
                                url: '${this.scriptSource}',
                                data: {
                                    cid: chapterid,
                                    page: p+1,
                                    key: guidkey
                                }
                            };
                        })
                        .then(request => $.ajax(request))
                        .then(script => {
                            eval(script);
                            return Promise.resolve(new URL(d[0], window.location.href).href);
                        });
                    });
                    resolve(Promise.all(promises));
                }
            });
        `;
    }

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(
            request,
            'div.detail-info div.detail-info-right p.detail-info-right-title span.detail-info-right-title-font',
            3,
        );
        let id = uri.pathname + uri.search;
        let title = data[0].innerText.trim();
        return new Manga(this, id, title);
    }

    async _getMangas() {
        const dom = await this._getDirectoryPage(1);
        // the number of the last page is the highest one of the pager
        const last = Math.max(
            1,
            ...[...dom.querySelectorAll('div.pager-list-left a')].map(
                (link) => parseInt(link.text.trim(), 10) || 0,
            ),
        );
        // the website allows a request in a second
        const pages = await inParallel(pagesFrom(2, last), (page) => this._getDirectoryPage(page), {
            concurrency: 2,
            perSecond: 1,
            wait: (ms) => this.wait(ms),
        });
        const mangas = new Map();
        [dom, ...pages]
            .flatMap((page) => [...page.querySelectorAll('ul.manga-list-1-list li')])
            // the first link of an entry (the cover) has the title
            .map((entry) => entry.querySelector('a[href]'))
            .filter((element) => element && element.title)
            .forEach((element) => {
                const id = this.getRootRelativeOrAbsoluteLink(element, this.url);
                mangas.set(id, { id, title: element.title.trim() });
            });
        return [...mangas.values()];
    }

    async _getDirectoryPage(page) {
        const uri = new URL(page > 1 ? `/directory/${page}.html` : '/directory/', this.url);
        return this.fetchDOM(new Request(uri, this.requestOptions), undefined, 3);
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const data = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            'ul.detail-main-list li a',
        );
        return data.map((element) => {
            const name = element.querySelector('p.title3, div.detail-main-list-main p');
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: (name ? name.textContent : element.title).replace(manga.title, '').trim(),
                language: 'english',
            };
        });
    }

    async _getPages(chapter) {
        // only the mobile website of this website (not the one of a subclass for another website)
        if (new URL(this.mobileURL).hostname !== 'm.' + new URL(this.url).hostname) {
            return this._getPagesFromReader(chapter);
        }
        // /manga/<slug>/c001/1.html => m.fanfox.net/roll_manga/<slug>/c001/1.html
        const path = new URL(chapter.id, this.url).pathname.replace('/manga/', '/roll_manga/');
        const request = new Request(new URL(path, this.mobileURL), this.requestOptions);
        request.headers.set('x-cookie', 'isAdult=1; readway=2');
        request.headers.set('x-referer', this.mobileURL + '/');
        const data = await this.fetchDOM(request, '#viewer source');
        return data
            .map((element) => element.dataset.original || element.getAttribute('src'))
            .filter(Boolean)
            .map((link) =>
                this.createConnectorURI({
                    url: new URL(link, request.url).href,
                    referer: this.mobileURL + '/',
                }),
            );
    }

    // the images from the script of the desktop reader, in a window
    async _getPagesFromReader(chapter) {
        const uri = new URL(chapter.id, this.url);
        let request = new Request(uri, this.requestOptions);
        const pages = await Engine.Request.fetchUI(request, this.script);

        const pageList = pages.map((link) =>
            this.createConnectorURI({
                url: link,
                referer: this.url,
            }),
        );

        const lastImage = await super._handleConnectorURI(pageList.slice(-1));
        // perform advertisement check and may remove last image: pageList.pop()
        //hash picture data
        const hash = bytesToHex(sha256Bytes(lastImage.data));

        //if picture hash is a known ad hash, remove picture
        if (this.adsHashes.includes(hash)) {
            pageList.pop();
        }

        return pageList;
    }

    async _handleConnectorURI(payload) {
        let request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', payload.referer);
        let response = await fetch(request);
        let data = await response.blob();
        return this._blobToBuffer(data);
    }
}

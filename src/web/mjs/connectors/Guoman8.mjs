import SinMH from './templates/SinMH.mjs';

export default class Guoman8 extends SinMH {
    constructor() {
        super();
        super.id = 'guoman8';
        super.label = '国漫吧 (Guoman8)';
        this.tags = ['manga', 'chinese'];
        this.url = 'https://www.guoman8.cc';
        this.requestOptions.headers.set('x-referer', this.url + '/');

        this.path = '/list/p-%PAGE%';
        this.queryMangasPageCount = 'div.pager-cont span.pager a:nth-last-of-type(2)';
        this.queryChapters = 'div.chapter-list ul li a';
        // the reader names the images in cInfo.fs (HaruNeko); older pages named them without the host of the images
        this.queryPagesScript = `
            new Promise(resolve => resolve(cInfo.fs.map(image => {
                if (/^(https?:)?\\/\\//.test(image) || typeof pageConfig === 'undefined' || !pageConfig.host || !pageConfig.host.auto) {
                    return new URL(image, window.location.href).href;
                }
                const host = String(pageConfig.host.auto);
                return (/^https?:\\/\\//.test(host) ? host : window.location.protocol + '//' + host) + image;
            })));
        `;
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:www\.)?guoman8\.cc$/.test(uri.origin);
    }
}

import Iken from './templates/Iken.mjs';

// The website runs VTheme (HaruNeko), whose API (api.azorafly.com) answers as the one of the Iken theme for the list
// and the chapters; the images are read from the page of a chapter, as HaruNeko does
export default class AzoraWorld extends Iken {
    constructor() {
        super();
        super.id = 'azoraworld';
        super.label = 'AzoraWorld (AzoraManga)';
        this.tags = ['webtoon', 'arabic', 'manga'];
        this.url = 'https://azorafly.com';
        this.apiURL = 'https://api.azorafly.com/api/';
    }

    async _getPages(chapter) {
        const id = JSON.parse(chapter.id);
        const uri = new URL(`/series/${id.series}/${id.chapter}`, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(
            request,
            'section[itemprop="articleBody"] figure source:not([itemprop])',
        );
        if (!data.length && id.paywalled) {
            throw new Error('Chapter is paywalled. Please login.');
        }
        return data.map((image) =>
            this.createConnectorURI({
                url: new URL(
                    (image.getAttribute('data-src') || image.getAttribute('src')).trim(),
                    request.url,
                ).href,
                referer: request.url,
            }),
        );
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

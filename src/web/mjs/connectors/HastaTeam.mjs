import PizzaReader from './templates/PizzaReader.mjs';

// The reader moved from FoOlSlide to PizzaReader (as the Hasta Team extension of Keiyoushi and HaruNeko read it)
export default class HastaTeam extends PizzaReader {
    constructor() {
        super();
        super.id = 'hastateam';
        super.label = 'Hasta Team';
        this.tags = ['manga', 'high-quality', 'italian', 'scanlation'];
        this.url = 'https://reader.hastateam.com';
    }

    async _getPages(chapter) {
        const pages = await super._getPages(chapter);
        // the reader may name its images with http, which it only answers with https
        return pages.map((link) =>
            this.createConnectorURI({
                url: link.replace(/^http:/, 'https:'),
                referer: this.url + '/',
            }),
        );
    }

    async _handleConnectorURI(payload) {
        let request = new Request(payload.url, this.requestOptions);
        request.headers.set('x-referer', payload.referer);
        let response = await fetch(request);
        let data = await response.blob();
        return this._blobToBuffer(data);
    }
}

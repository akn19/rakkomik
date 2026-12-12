import WordPressMangastream from './templates/WordPressMangastream.mjs';

// Sushi Scan (sushiscan.net), as the extension of Keiyoushi (fr/sushiscan) reads it: MangaThemesia with its directory at
// /catalogue, two requests a second.
export default class SushiScans extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'sushiscans';
        super.label = 'Sushi Scans';
        this.tags = ['manga', 'french'];
        this.url = 'https://sushiscan.net';
        this.path = '/catalogue/list-mode/';
        this.requestsPerSecond = 2;
        this.requestOptions.headers.set('x-referer', this.url);
    }

    async _getPages(chapter) {
        const pages = await super._getPages(chapter);
        return pages.map((link) => this.createConnectorURI(link));
    }

    async _handleConnectorURI(payload) {
        await this.wait(1500);
        let request = new Request(payload, this.requestOptions);
        request.headers.set(
            'Accept',
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        );
        let response = await fetch(request);
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }
}

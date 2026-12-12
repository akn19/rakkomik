import WordPressMadara from './templates/WordPressMadara.mjs';

export default class HunterScan extends WordPressMadara {
    constructor() {
        super();
        super.id = 'hunterscan';
        super.label = 'Hunters Scan';
        this.tags = ['manga', 'webtoon', 'portuguese'];
        this.url = 'https://readhunters.xyz';
        this.mangaSubString = 'read';
        this.chapterMode = 'ajax-paginated';
        // the reader draws every image into a canvas, which names the image
        this.queryPages = 'canvas.protected-chapter-canvas[data-page-url]';
        this.imageAttributes = ['data-page-url'];
    }

    _getImageSource(element) {
        // a canvas may name its image with http, which is loaded with https (as Keiyoushi does)
        return super._getImageSource(element).replace(/^http:\/\//, 'https://');
    }
}

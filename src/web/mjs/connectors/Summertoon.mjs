import WordPressMangastream from './templates/WordPressMangastream.mjs';

// Summertoon (summertoons.org), as the extension of Keiyoushi (tr/summertoon) reads it: one request a second, and the
// chapters of the members show a sign-in prompt in place of their images.
export default class Summertoon extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'summertoon';
        super.label = 'Summertoon';
        this.tags = ['webtoon', 'turkish', 'scanlation'];
        this.url = 'https://summertoons.org';
        this.path = '/manga/list-mode/';
        this.requestsPerSecond = 1;
    }

    _getPagesFromImages(dom) {
        if (dom.querySelector('#readerarea .wmcp-paywall-wrapper')) {
            throw new Error('This chapter is for the members of Summertoon only.');
        }
        return super._getPagesFromImages(dom);
    }
}

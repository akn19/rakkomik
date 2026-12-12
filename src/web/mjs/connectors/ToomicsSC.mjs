import Toomics from './templates/Toomics.mjs';

/**
 *
 */
export default class ToomicsSC extends Toomics {
    /**
     *
     */
    constructor() {
        super();
        super.id = 'toomics-sc';
        super.label = 'Toomics (Simplified Chinese)';
        this.tags = ['webtoon', 'chinese'];
        this.url = 'https://global.toomics.com/sc'; // URL for copy/paste detection
        this.requestOptions.headers.set('x-cookie', 'content_lang=zh_cn');

        // the lists of the website: the ranking and the new series
        this.path = ['/sc/webtoon/ranking', '/sc/webtoon/new_comics'];
    }
}

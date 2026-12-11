import WordPressMangastream from './templates/WordPressMangastream.mjs';

export default class KomikIndo extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'komikindo';
        super.label = 'KomikIndo';
        this.tags = ['manga', 'indonesian'];
        // the Komikindo extension of Keiyoushi: komikindo.click
        this.url = 'https://komikindo.click';
        // the image hosts answer 403 to a request without the website as referrer
        this.requestOptions.headers.set('x-referer', this.url + '/');
        this.path = '/manga/list-mode/';
    }
}

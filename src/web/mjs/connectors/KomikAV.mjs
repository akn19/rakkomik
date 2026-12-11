import WordPressMangastream from './templates/WordPressMangastream.mjs';

export default class KomikAV extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'komikav';
        super.label = 'APKomik';
        this.tags = ['manga', 'indonesian'];
        // apkomik.cc leads there
        this.url = 'https://01.apkomik.com';
        // the image hosts answer 403 to a request without the website as referrer
        this.requestOptions.headers.set('x-referer', this.url + '/');
        this.path = '/manga/list-mode/';
    }
}

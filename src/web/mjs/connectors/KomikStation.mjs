import WordPressMangastream from './templates/WordPressMangastream.mjs';

export default class KomikStation extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'komikstation';
        super.label = 'KomikStation';
        this.tags = ['manga', 'indonesian'];
        // the Komik Station extension of Keiyoushi: komikstation.org
        this.url = 'https://komikstation.org';
        this.path = '/manga/list-mode/';

        this.queryMangas = 'div#content div.soralist ul li a.series';
    }
}

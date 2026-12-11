import WordPressMangastream from './templates/WordPressMangastream.mjs';

export default class MangaSusuku extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'mangasusuku';
        super.label = 'MangaSusuku';
        this.tags = ['manga', 'indonesian'];
        // the Mangasusu extension of Keiyoushi (its domain, and the directory /komik)
        this.url = 'https://mangasusuku.com';
        this.path = '/komik/list-mode/';
    }
}

import WordPressMangastream from './templates/WordPressMangastream.mjs';

export default class Ngomik extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'ngomik';
        super.label = 'Ngomik';
        this.tags = ['manga', 'indonesian'];
        // the Ngomik extension of Keiyoushi: 02.ngomik.cc (the former image hosts cdn.ngomik.in are gone)
        this.url = 'https://02.ngomik.cc';
        this.path = '/manga/list-mode/';
    }
}

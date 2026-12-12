import MangaNel from './MangaNel.mjs';

// The website runs MangaBox: www.saiyanmanga.com is the current mirror of the Manganato extension of Keiyoushi
export default class MangaNato extends MangaNel {
    constructor() {
        super();
        super.id = 'manga-nato';
        super.label = 'Manga Nato';
        this.tags = ['manga', 'webtoon', 'english'];
        this.url = 'https://www.saiyanmanga.com';
    }
}

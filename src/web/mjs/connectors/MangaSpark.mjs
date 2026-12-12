import WordPressMadara from './templates/WordPressMadara.mjs';

export default class MangaSpark extends WordPressMadara {
    constructor() {
        super();
        super.id = 'mangaspark';
        super.label = 'مانجا سبارك (MangaSpark)';
        this.tags = ['manga', 'webtoon', 'arabic'];
        this.url = 'https://sparkmanga.net';
        this.chapterMode = 'ajax';
        this.queryPages = 'div.wp-manga-chapter-img source, div.reading-content source';
    }
}

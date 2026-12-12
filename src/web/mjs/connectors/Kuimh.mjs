import MH from './templates/MH.mjs';

export default class kuimh extends MH {
    constructor() {
        super();
        super.id = 'kuimh';
        super.label = '酷爱漫画 (Kuimh)';
        this.tags = ['manga', 'webtoon', 'chinese'];
        this.url = 'https://www.woimh.com';
        // the entries with a style of their own are not chapters (HaruNeko)
        this.queryChapter = 'div#chapterlistload ul#detail-list-select li:not([style]) a';
    }
}

import WordPressMadara from './templates/WordPressMadara.mjs';

export default class ManhwaLatino extends WordPressMadara {
    constructor() {
        super();
        super.id = 'manhwalatino';
        super.label = 'Manhwa-Latino';
        this.tags = ['webtoon', 'hentai', 'spanish'];
        this.url = 'https://manhwa-latino.com';
        this.requestOptions.headers.set('x-referer', this.url);
        this.listMode = 'archive';
        this.queryChapters = 'li.wp-manga-chapter div.mini-letters > a';
        this.queryPages = 'div.page-break source.wp-manga-chapter-img';
    }
}

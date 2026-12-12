import WordPressMadara from './templates/WordPressMadara.mjs';

export default class MangaScantrad extends WordPressMadara {
    constructor() {
        super();
        super.id = 'manga-scantrad';
        super.label = 'Manga-Scantrad';
        this.tags = ['manga', 'webtoon', 'french'];
        this.url = 'https://manga-scantrad.com';
        this.chapterMode = 'ajax';
        // the reader of the website keeps the link of an image in an attribute of its own
        this.imageAttributes = ['data-mst-reader-src', ...this.imageAttributes];
    }
}

import MangaReaderCMS from './templates/MangaReaderCMS.mjs';

// The website runs My Manga Reader CMS (as HaruNeko reads it)
export default class OnManga extends MangaReaderCMS {
    constructor() {
        super();
        super.id = 'onmanga';
        super.label = 'On Manga';
        this.tags = ['webtoon', 'arabic'];
        this.url = 'https://www.onma.top';

        this.queryChapters = 'ul.chapters li h5';
        // the page of a manga names it in `div.single-managa` (sic)
        this.queryTitleForURI = 'div.single-managa div.panel-heading, h2.widget-title';
    }
}

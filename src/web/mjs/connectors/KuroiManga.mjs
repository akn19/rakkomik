import WordPressMadara from './templates/WordPressMadara.mjs';

export default class KuroiManga extends WordPressMadara {
    constructor() {
        super();
        super.id = 'kuroimanga';
        super.label = 'Kuroi Manga';
        this.tags = ['manga', 'turkish', 'webtoon'];
        this.url = 'https://www.kuroimanga.site';
        this.chapterMode = 'ajax';
        // an entry links its chapter twice: around the thumbnail, then around the title
        this.queryChapters = 'li.wp-manga-chapter a:not(:has(source))';
    }
}

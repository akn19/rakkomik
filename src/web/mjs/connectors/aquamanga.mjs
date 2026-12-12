import WordPressMadara from './templates/WordPressMadara.mjs';

export default class AquaManga extends WordPressMadara {
    constructor() {
        super();
        super.id = 'aquamanga';
        super.label = 'AquaManga';
        this.tags = ['manga', 'english', 'webtoon'];
        this.url = 'https://aquamanga.io';
        // a theme of its own on top of Madara
        this.listMode = 'archive';
        this.queryMangas = '.aqua-manga-card .aqua-manga-card__title a';
        this.queryChapters = 'li.wp-manga-chapter > a, a.aqua-ch-item, .aqua-ch-item a';
        this.queryChaptersTitle = '.aqua-ch-item__name';
    }
}

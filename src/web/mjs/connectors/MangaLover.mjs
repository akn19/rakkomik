import WordPressMadara from './templates/WordPressMadara.mjs';

export default class MangaLover extends WordPressMadara {
    constructor() {
        super();
        super.id = 'mangalover';
        super.label = '3asq (مانجا العاشق)';
        this.tags = ['manga', 'arabic'];
        this.url = 'https://3asq.online';
        this.listMode = 'archive';
        // links that open in a new tab lead elsewhere
        this.queryMangas = 'div.post-title h3 a:not([target])';
        this.chapterMode = 'ajax';
    }
}

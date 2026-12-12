import WordPressMadara from './templates/WordPressMadara.mjs';

export default class AllPornComic extends WordPressMadara {
    constructor() {
        super();
        super.id = 'allporncomic';
        super.label = 'AllPornComic';
        this.tags = ['hentai', 'porn', 'english'];
        this.url = 'https://allporncomic.com';
        // a theme of its own on top of Madara
        this.listMode = 'archive';
        this.mangaSubString = 'porncomic';
        this.queryMangas =
            'div.page-item-detail .mdr-cg-title a, div.page-item-detail .post-title a';
        // the first link of an entry leads to the chapter
        this.queryChapters = 'li.wp-manga-chapter a';
        this.queryChaptersTitle = '.mdr-ct-name';
    }
}

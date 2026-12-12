import WordPressMadara from './templates/WordPressMadara.mjs';

export default class GourmetScans extends WordPressMadara {
    constructor() {
        super();
        super.id = 'gourmetscans';
        super.label = 'Gourmet Scans';
        this.tags = ['webtoon', 'english'];
        this.url = 'https://gourmetsupremacy.com';
        this.mangaSubString = 'project';
        // the archive of the website comes from the template of the WP Manga plugin
        this.ajaxTemplate = 'wp-manga/content/content-archive';
    }
}

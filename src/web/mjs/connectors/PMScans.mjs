import WordPressMangastream from './templates/WordPressMangastream.mjs';

// Rackus (rackusreads.com), as HaruNeko reads it: the pages of the credits of the group are left out of a chapter.
const CREDITS = /(00-FL-creds|Z-END-CREDITS)(-\d+)?\.webp$/;

export default class PMScans extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'pmscans';
        super.label = 'Rackus';
        this.tags = ['manga', 'webtoon', 'scanlation', 'english'];
        this.url = 'https://rackusreads.com';
        this.path = '/manga/list-mode/';
    }

    async _getPages(chapter) {
        const pages = await super._getPages(chapter);
        return pages.filter((link) => !CREDITS.test(new URL(link).pathname));
    }
}

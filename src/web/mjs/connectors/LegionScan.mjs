import WordPressMangastream from './templates/WordPressMangastream.mjs';

// The website runs MangaThemesia in /wp (https://legionscans.com/wp is the address of the Cerberus Series extension of Keiyoushi)
export default class LegionScan extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'legionscan';
        super.label = 'LegionScan';
        this.tags = ['webtoon', 'english', 'manga', 'spanish'];
        this.url = 'https://legionscans.com';
        this.path = '/wp/manga/list-mode/';
    }
}

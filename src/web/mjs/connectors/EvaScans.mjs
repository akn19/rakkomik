import WordPressMangastream from './templates/WordPressMangastream.mjs';

// The website runs MangaThemesia with its series under /series/ (as HaruNeko reads it)
export default class EvaScans extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'evascans';
        super.label = 'ManWe';
        this.tags = ['webtoon', 'english', 'scanlation'];
        this.url = 'https://evascans.net';
        this.path = '/series/list-mode/';
        this.requestOptions.headers.set('x-referer', this.url);
    }
}

import WordPressMangastream from './templates/WordPressMangastream.mjs';

// The website runs MangaThemesia (as the Bokugen Translation extension of Keiyoushi reads it)
export default class Bokugents extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'bokugents';
        super.label = 'Bokugen Translations';
        this.tags = ['webtoon', 'spanish', 'manga', 'scanlation'];
        this.url = 'https://bokugents.com';
        this.path = '/manga/list-mode/';
        // the limit of the website (Keiyoushi: 3 requests a second)
        this.requestsPerSecond = 3;
    }
}

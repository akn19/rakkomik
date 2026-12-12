import ReadManga from './ReadManga.mjs';

export default class SelfManga extends ReadManga {
    constructor() {
        super();
        super.id = 'selfmanga';
        super.label = 'SelfManga';
        this.tags = ['manga', 'russian'];
        this.url = 'https://1.selfmanga.live';
        this.links = {
            login: 'https://grouple.co/internal/auth/login',
        };

        this.preferSubtitleAsMangaTitle = false;
    }
}

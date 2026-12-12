import WordPressMadara from './templates/WordPressMadara.mjs';

export default class KlikManga extends WordPressMadara {
    constructor() {
        super();
        super.id = 'klikmanga';
        super.label = 'KlikManga';
        this.tags = ['manga', 'webtoon', 'indonesian'];
        // klikmanga.org (the domain of the KlikManga extension of Keiyoushi) leads to the current one, which the connector follows
        this.url = 'https://v1.klikmanga.net';
        this.chapterMode = 'ajax';
        this.hub = {
            url: 'https://klikmanga.org/',
            domains: /^https:\/\/v\d+\.klikmanga\.[a-z]+$/,
        };
    }
}

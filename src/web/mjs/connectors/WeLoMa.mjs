import FlatManga from './templates/FlatManga.mjs';

// The same website as LoveHug (both moved to weloma.net), read as the extension of Keiyoushi reads it
export default class WeLoMa extends FlatManga {
    constructor() {
        super();
        super.id = 'weloma';
        super.label = 'WeLoveManga';
        this.tags = ['manga', 'hentai', 'raw', 'japanese'];
        this.url = 'https://weloma.net';
        this.requestOptions.headers.set('x-referer', this.url);

        // the chapters are the links of the list, named by their title
        this.queryChapterLink = '';
    }
}

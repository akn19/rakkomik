import FlatManga from './templates/FlatManga.mjs';

// The same website as WeLoMa (both moved to weloma.net), read as the extension of Keiyoushi reads it
export default class WeLoveManga extends FlatManga {
    constructor() {
        super();
        super.id = 'lovehug';
        super.label = 'WeLoveManga';
        this.tags = ['manga', 'hentai', 'raw', 'japanese'];
        this.url = 'https://weloma.net';
        this.requestOptions.headers.set('x-referer', this.url);

        // the chapters are the links of the list, named by their title
        this.queryChapterLink = '';
    }
}

import CoreView from './templates/CoreView.mjs';
import Manga from '../engine/Manga.mjs';

export default class MagComi extends CoreView {
    constructor() {
        super();
        super.id = 'magcomi';
        super.label = 'MAGCOMI';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://magcomi.com';

        // the lists of the website in its API (as the extension of Keiyoushi names them): the running series, the
        // one-shots, the prizes and others, the finished and paused series
        this.seriesListIds = [
            '2550689798442777403',
            '2550689798442777409',
            '2550689798442777417',
            '2550689798442777419',
            '2550689798442777427',
            '2550689798442777432',
            '2550689798442777435',
            '2550689798442777437',
            '2550689798442777447',
        ];
    }

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, 'head title');
        let id = uri.pathname;
        let title = data[0].text.split('|')[0].trim();
        return new Manga(this, id, title);
    }
}

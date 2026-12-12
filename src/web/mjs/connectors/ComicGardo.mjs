import CoreView from './templates/CoreView.mjs';

export default class ComicGardo extends CoreView {
    constructor() {
        super();
        super.id = 'comicgardo';
        super.label = 'コミックガルド (Comic Gardo)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://comic-gardo.com';

        // the lists of the website in its API (as the extension of Keiyoushi names them): the series, the anthologies
        // and one-shots, and the finished series
        this.seriesListIds = [
            '10834108156664921090',
            '2551460909910482483',
            '10834108156664921091',
        ];
    }
}

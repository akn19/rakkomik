import CoreView from './templates/CoreView.mjs';

export default class ComicAction extends CoreView {
    constructor() {
        super();
        super.id = 'comicaction';
        super.label = 'webアクション (Comic Action)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://comic-action.com';

        // the lists of the website in its API (as the extension of Keiyoushi names them): the series, Manga Action, the
        // one-shots and the campaigns
        this.seriesListIds = [
            '14079602755641808866',
            '14079602755641808844',
            '14079602755641808862',
            '14079602755641808870',
            '14079602755641808869',
            '14079602755641808856',
            '14079602755641808865',
            '14079602755641808871',
            '10834108156759733726',
            '10834108156759733716',
            '10834108156759733722',
            '10834108156759733723',
        ];
    }
}

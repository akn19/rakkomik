import CoreView from './templates/CoreView.mjs';

export default class TonariNoYoungJump extends CoreView {
    constructor() {
        super();
        super.id = 'tonarinoyoungjump';
        super.label = 'となりのヤングジャンプ (Tonari no Young Jump)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://tonarinoyj.jp';
        // the lists of the website in its API (as the extension of Keiyoushi names them): the running series, the
        // one-shots and the guest series
        this.seriesListIds = [
            '3269632237330951493',
            '3269632237330951504',
            '3269632237330951514',
            '3269632237330951522',
            '10834108156636443058',
            '3269632237330951523',
            '3269632237330951526',
        ];
        this.queryPages = 'p.page-area[data-src]';
    }
}

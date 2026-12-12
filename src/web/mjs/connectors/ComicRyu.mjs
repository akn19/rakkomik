import YoungChampion from './YoungChampion.mjs';

/*
 * COMICリュウ moved to comic-ryu.jp and the ComiciViewer (Keiyoushi: src/ja/comicryu, comiciviewer theme), the old
 * /lineup/ pages are gone.
 */
export default class ComicRyu extends YoungChampion {
    constructor() {
        super();
        super.id = 'comicryu';
        super.label = 'COMICリュウ';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://comic-ryu.jp';
        this.links = {
            login: 'https://comic-ryu.jp/signin',
        };
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:www\.)?comic-ryu\.jp$/.test(uri.origin);
    }
}

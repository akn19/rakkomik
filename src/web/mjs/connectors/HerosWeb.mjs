import YoungChampion from './YoungChampion.mjs';

/*
 * HERO'S Web: a website of the ComiciViewer now (the extension of Keiyoushi, ja/herosweb, reads it with the theme
 * comiciviewer), see YoungChampion.mjs.
 */
export default class HerosWeb extends YoungChampion {
    constructor() {
        super();
        super.id = 'herosweb';
        super.label = "Hero's (ヒーローズ)";
        this.tags = ['manga', 'japanese'];
        this.url = 'https://heros-web.com';
        this.links = {
            login: 'https://heros-web.com/signin',
        };
    }
}

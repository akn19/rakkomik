import YoungChampion from './YoungChampion.mjs';

export default class COMICMeDu extends YoungChampion {
    constructor() {
        super();
        super.id = 'comicmedu';
        super.label = 'COMIC MeDu (こみっくめづ)';
        this.tags = ['manga', 'japanese'];
        // the website moved to G-Comi (as HaruNeko and Keiyoushi, ja/gcomi, name it)
        this.url = 'https://g-comi.jp';
        this.links = {
            login: 'https://g-comi.jp/signin',
        };
    }
}

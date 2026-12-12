import MangaToon from './templates/MangaToon.mjs';

export default class MangaToonTH extends MangaToon {
    constructor() {
        super();
        super.id = 'mangatoon-fr';
        super.label = 'MangaToon (French)';
        this.tags = ['webtoon', 'french'];
        this.url = 'https://mangatoon.mobi/fr';
        // the French lists moved to their own host (the old address redirects to its first page, without the number)
        this.listURL = 'https://fr.mangatoon.mobi';
        this.path = '/genre/comic?page=';
    }
}

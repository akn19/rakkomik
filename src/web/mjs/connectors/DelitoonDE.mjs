import Delitoon from './Delitoon.mjs';

// Delitoon (German) became Lezhin (German) on the same platform (Balcony), on www.lezhinde.com
export default class DelitoonDE extends Delitoon {
    constructor() {
        super();
        super.id = 'delitoonde';
        super.label = 'Delitoon (German)';
        this.tags = ['webtoon', 'german'];
        this.url = 'https://www.lezhinde.com';
        this.api = this.url + '/api/balcony-api-v2/';
        this.links = {
            login: 'https://www.lezhinde.com/user/login',
        };
        this.requestOptions.headers.set('x-balcony-id', 'LEZHINDE_COM');
        this.requestOptions.headers.set('x-balcony-timeZone', 'Europe/Berlin');
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    // links of the old domain still name the same series
    canHandleURI(uri) {
        return /^(www\.)?(lezhinde\.com|delitoon\.de)$/.test(uri.hostname);
    }
}

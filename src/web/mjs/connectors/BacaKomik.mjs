import KomikIndoTheme from './templates/KomikIndoTheme.mjs';

// BacaKomik (bacakomik.my): the theme of KomikIndo with its list at /daftar-komik, as the BacaKomik extension of Keiyoushi reads it
export default class BacaKomik extends KomikIndoTheme {
    constructor() {
        super();
        super.id = 'bacakomik';
        super.label = 'BacaKomik';
        this.tags = ['manga', 'indonesian'];
        this.url = 'https://bacakomik.my';
        // the image hosts answer 403 to a request without the website as referrer
        this.requestOptions.headers.set('x-referer', this.url + '/');
        this.listPath = '/daftar-komik';
    }
}

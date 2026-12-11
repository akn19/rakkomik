import KomikIndoTheme from './templates/KomikIndoTheme.mjs';

// KomikIndoID (komikindo.ch): the theme of KomikIndo, as the KomikIndoID extension of Keiyoushi reads it
export default class KomikIndoId extends KomikIndoTheme {
    constructor() {
        super();
        super.id = 'komikindoid';
        super.label = 'KomikIndoId';
        this.tags = ['manga', 'indonesian'];
        this.url = 'https://komikindo.ch';
        // the image hosts answer 403 to a request without the website as referrer
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }
}

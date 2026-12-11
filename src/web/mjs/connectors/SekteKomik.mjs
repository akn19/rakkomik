import ColorlibAnime from './templates/ColorlibAnime.mjs';

// SekteKomik (01.sektekomik.id): the theme ColorlibAnime, as the SekteKomik extension of Keiyoushi reads it
export default class SekteKomik extends ColorlibAnime {
    constructor() {
        super();
        super.id = 'sektekomik';
        super.label = 'SEKTEKOMIK.COM';
        this.tags = ['webtoon', 'indonesian'];
        this.url = 'https://01.sektekomik.id';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    // the page closes its window when the list of blocked addresses of the application keeps its advertisements away
    async _initializeConnector() {
        const request = new Request(this.url + '/', this.requestOptions);
        return Engine.Request.fetchUI(request, '', 60000, true, { blacklist: false });
    }
}

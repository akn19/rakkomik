import WordPressMangastream from './templates/WordPressMangastream.mjs';
import Manga from '../engine/Manga.mjs';

// Noromax (noromax02.my.id): MangaThemesia, as the Noromax extension of Keiyoushi reads it. The website changes its domain, so
// the address is a setting; the chapters of the members (🔒 in the number) have no pages and are left out.
export default class Noromax extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'noromax';
        super.label = 'Noromax';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = { url: 'https://www.noromax.my.id/', domains: /^https:\/\/noromax\d+\.my\.id$/ };
        this.tags = ['manga', 'indonesian'];
        this.config = {
            url: {
                label: 'URL',
                description: `This website changes its domain regularly.\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: 'https://noromax02.my.id',
            },
        };
        this.path = '/manga/list-mode/';
        this.queryChapters = 'div#chapterlist ul li:not([data-num*="🔒"]) div.eph-num a';
        this.queryPages = 'div#readerarea img[src]:not([src=""]):not(noscript img)';
    }

    get url() {
        // an origin, without a slash at the end: canHandleURI compares it with the origin of a link
        return this.config ? this.config.url.value.trim().replace(/\/+$/, '') : undefined;
    }

    set url(value) {
        if (this.config && value) {
            this.config.url.value = value;
            Engine.Settings.save();
        }
    }

    canHandleURI(uri) {
        // the links of the earlier domains (noromax.my.id, ...) as well
        return (
            uri.origin === this.url || /^https?:\/\/(?:www\.)?noromax\d*\.my\.id$/.test(uri.origin)
        );
    }

    async _getMangaFromURI(uri) {
        // the title as the list names it: the status of a manga (its folder) follows its title
        const manga = await super._getMangaFromURI(uri);
        return new Manga(this, manga.id, manga.title.replace(/Bahasa Indonesia$/i, '').trim());
    }

    async _getMangas() {
        const mangas = await super._getMangas();
        mangas.forEach(
            (manga) => (manga.title = manga.title.replace(/Bahasa Indonesia$/i, '').trim()),
        );
        return mangas;
    }
}

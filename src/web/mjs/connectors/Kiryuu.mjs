import NatsuId from './templates/NatsuId.mjs';

// Kiryuu (v7.kiryuu.to) runs on the theme Natsu ID since it left kiryuu.org, as the Kiryuu extension of Keiyoushi reads it
export default class Kiryuu extends NatsuId {
    constructor() {
        super();
        super.id = 'kiryuu';
        super.label = 'Kiryuu';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = { url: 'https://kiryuu.io/', domains: /^https:\/\/v\d+\.kiryuu\.[a-z]+$/ };
        this.tags = ['manga', 'indonesian'];
        this.config.url.value = 'https://v7.kiryuu.to';
        // Keiyoushi asks the first page of the list of chapters of Kiryuu
        this.chapterListPage = 1;
    }

    canHandleURI(uri) {
        // the links of the earlier domains (kiryuu.org, v6.kiryuu.to, ...) as well
        return (
            uri.origin === this.url ||
            /^https?:\/\/(?:[\w-]+\.)?kiryuu\.(?:to|org|id)$/.test(uri.origin)
        );
    }

    async _getPages(chapter) {
        // the images of advertisement between the pages
        const fakeLinkPatterns = [
            /[.,]5\.(jpg|png)$/i,
            /iklan\.(jpg|png)$/i,
            /zz\.(jpg|png)$/i,
            /\.filerun\./i,
        ];
        const pageList = await super._getPages(chapter);
        return pageList.filter((link) => !fakeLinkPatterns.some((pattern) => pattern.test(link)));
    }
}

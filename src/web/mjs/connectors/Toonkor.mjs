import GnuBoard5BootstrapBasic2 from './templates/GnuBoard5BootstrapBasic2.mjs';

// read as the Toonkor extension of Keiyoushi reads it
export default class Toonkor extends GnuBoard5BootstrapBasic2 {
    constructor() {
        super();
        super.id = 'toonkor';
        super.label = 'Toonkor';
        this.tags = ['webtoon', 'korean'];
        // the website moves to a new domain every few days: this one (like the older ones) redirects to the current one
        this.url = 'https://009.toonkor.net';
        // the current and the older domains of the website
        this.hostRegexp = /^https?:\/\/(?:\d+\.toonkor\.net|toonkor\d*\.[a-z]+|tkor\d*\.[a-z]+)$/;

        this.queryMangas = 'div.section-item-inner div.section-item-title a';
        this.queryChapters = 'table.web_list tr td.content__title';
    }

    canHandleURI(uri) {
        return this.hostRegexp.test(uri.origin);
    }

    async _initializeConnector() {
        const response = await fetch(new Request(this.url, this.requestOptions));
        this.url = new URL(response.url).origin;
        console.log(`Assigned URL '${this.url}' to ${this.label}`);
    }

    async _getMangasFromPage(page) {
        const request = new Request(new URL(page, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, this.queryMangas, 3);
        return data
            .map((element) => ({
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: (element.querySelector('h3') || element).textContent.trim(),
            }))
            .filter((manga) => manga.title);
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, this.queryChapters);
        return data
            .filter((element) => element.dataset.role)
            .map((element) => {
                // the cell also shows the number of comments and the date: the link names the chapter
                const link = element.querySelector('a.tk-eplnk');
                const title = (link && link.getAttribute('aria-label')) || element.textContent;
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element.dataset.role, this.url),
                    title: title.replace(manga.title, '').trim() || title.trim(),
                    language: '',
                };
            });
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const scripts = await this.fetchDOM(request, 'script');
        // the images are in a base64 blob that one of the scripts assigns to `toon_img`
        const encoded = scripts
            .map((script) => script.textContent.match(/toon_img\s*=\s*'([^']+)'/))
            .find(Boolean);
        if (!encoded) {
            return [];
        }
        const bytes = Uint8Array.from(atob(encoded[1]), (character) => character.charCodeAt(0));
        const html = new TextDecoder().decode(bytes);
        return [...html.matchAll(/src="([^"]*)"/g)].map((match) =>
            this.getAbsolutePath(match[1], this.url),
        );
    }
}

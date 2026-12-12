import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class TCBScans extends Connector {
    constructor() {
        super();
        super.id = 'tcbscans';
        super.label = 'TCB Scans';
        this.tags = ['manga', 'english', 'scanlation'];
        this.url = 'https://tcbonepiecechapters.com';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.order-1 h1, div.px-4.py-6 > h1');
        return new Manga(this, uri.pathname, data[0].textContent.trim());
    }

    async _getMangas() {
        const uri = new URL('/projects', this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.bg-card a[href].text-white');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.textContent.trim(),
            };
        });
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.grid a[href]');
        return data.map((element) => {
            // "<manga> Chapter 1100" and the name of the chapter below it
            const heading = [...element.querySelectorAll('div.font-bold:not(.flex)')]
                .map((node) => node.textContent.trim())
                .join(' ');
            const description = element.querySelector('.text-gray-500');
            const number = heading.match(/\d+.?\d+$/);
            let title = number ? 'Chapter ' + number[0] : heading;
            if (description && description.textContent.trim()) {
                title += ': ' + description.textContent.trim();
            }
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: title.trim(),
                language: '',
            };
        });
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const request = new Request(uri, this.requestOptions);
        // a <source> of the website itself names a srcset, the images are the former <img> with a src
        const data = await this.fetchDOM(
            request,
            'picture source[src], .image-container source[src]',
        );
        return data.map((element) => this.getAbsolutePath(element, request.url));
    }
}

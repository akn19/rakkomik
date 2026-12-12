import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class ZeurelScan extends Connector {
    constructor() {
        super();
        super.id = 'zeurelscan';
        super.label = 'ZeurelScan';
        this.tags = ['manga', 'webtoon', 'italian'];
        this.url = 'https://www.zeurelscan.com';
    }

    canHandleURI(uri) {
        return (
            uri.hostname.replace(/^www\./, '') === new URL(this.url).hostname.replace(/^www\./, '')
        );
    }

    async _getMangaFromURI(uri) {
        const request = new Request(new URL(uri.pathname, this.url), this.requestOptions);
        const [data] = await this.fetchDOM(request, 'div.series-header h1, div.series-meta h1');
        return new Manga(this, uri.pathname, data.textContent.trim());
    }

    async _getMangas() {
        const request = new Request(new URL('/series', this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'a.series-card');
        return data.map((element) => {
            const title = element.querySelector('span.series-title');
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: (title || element).textContent.trim(),
            };
        });
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div.chapter');
        const links = data.map((chapter) => chapter.querySelector('a')).filter(Boolean);
        return links.map((element) => {
            // only the own text of the link: "#12 – Title" (the date and the views are in elements of their own)
            const text = [...element.childNodes]
                .filter((node) => node.nodeType === Node.TEXT_NODE)
                .map((node) => node.textContent)
                .join(' ')
                .replace(/\s+/g, ' ');
            const label = text.includes('#') ? text.slice(text.indexOf('#') + 1) : text;
            const separator = label.indexOf('–');
            const number = (separator < 0 ? label : label.slice(0, separator)).trim();
            const name = separator < 0 ? '' : label.slice(separator + 1).trim();
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: name ? `${number} - ${name}` : `Capitolo ${number}`,
            };
        });
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        // the reader may answer with status 400 and still hold the images (fetchDOM reads any HTML answer)
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.reader source');
        return data.map((image) => this.getAbsolutePath(image, request.url));
    }
}

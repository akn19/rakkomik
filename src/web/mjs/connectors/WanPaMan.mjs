import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class WanPaMan extends Connector {
    constructor() {
        super();
        super.id = 'wanpaman';
        super.label = 'Wan-Pa Man';
        this.tags = ['manga', 'japanese'];
        this.url = 'http://galaxyheavyblow.web.fc2.com';
    }

    async _getMangas() {
        return [
            {
                id: this.url,
                title: this.label,
            },
        ];
    }

    // the links to the image viewer of FC2 on the page (HaruNeko reads them without a browser window too)
    async _getChapters(manga) {
        const request = new Request(new URL(manga.id), this.requestOptions);
        const response = await fetch(request);
        const bytes = await response.arrayBuffer();
        // the page may not be UTF-8: decode it with the charset it names
        const head = new TextDecoder('latin1').decode(bytes.slice(0, 4096));
        const charset = (head.match(/charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
        let html;
        try {
            html = new TextDecoder(charset).decode(bytes);
        } catch {
            html = new TextDecoder('utf-8').decode(bytes);
        }
        return [...this.createDOM(html).querySelectorAll('a[href*="imageviewer"]')]
            .map((link) => ({
                id: this.getAbsolutePath(link, request.url),
                title: link.textContent.trim(),
            }))
            .reverse();
    }

    async _getPages(chapter) {
        let uri = new URL(chapter.id, this.url);
        let rest = [uri.pathname + uri.searchParams.get('aid')];
        rest.push(uri.searchParams.get('iid'));
        rest.push('metadata.json?_=' + Date.now());

        let request = new Request(new URL(rest.join('/'), this.url), this.requestOptions);
        let data = await this.fetchJSON(request);

        return data.imageItemList.map((page) => {
            rest.pop();
            rest.push(page.fileName);
            return this.getAbsolutePath(rest.join('/'), this.url);
        });
    }

    async _getMangaFromURI() {
        return new Manga(this, this.url, this.label);
    }
}

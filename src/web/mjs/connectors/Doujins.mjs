import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class Doujins extends Connector {
    constructor() {
        super();
        super.id = 'doujins';
        super.label = 'Doujins';
        this.tags = ['hentai', 'english'];
        this.url = 'https://doujins.com';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const dom = await this.fetchDOM(request, undefined, 3);
        // the last link of the folder path names the gallery; the title of the page carries the name of the website too
        const folder = [...dom.querySelectorAll('.folder-title a')].pop();
        const title = (folder || dom.querySelector('head title')).textContent.trim();
        return new Manga(this, uri.pathname, title);
    }

    async _getMangas() {
        // the website only lists its galleries by date (three days a page) or by search
        throw new Error(
            'This website does not provide a manga list, please copy and paste the URL containing the images directly from your browser into HakuNeko.',
        );
    }

    async _getChapters(manga) {
        // a gallery is its own single chapter
        return [{ id: manga.id, title: manga.title, language: '' }];
    }

    async _getPages(chapter) {
        const request = new Request(this.url + chapter.id, this.requestOptions);
        const data = await this.fetchDOM(request, 'source.doujin');
        // the link of the image is encoded twice in the page (`&amp;amp;`)
        return data.map((element) =>
            this.getAbsolutePath(element.dataset.file.replace(/amp;/g, ''), request.url),
        );
    }
}

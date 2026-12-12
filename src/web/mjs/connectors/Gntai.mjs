import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// GNTAI, as HaruNeko reads it (Keiyoushi has no extension for it)
export default class Gntai extends Connector {
    constructor() {
        super();
        super.id = 'gntai';
        super.label = 'GNTAI';
        this.tags = ['hentai', 'spanish'];
        this.url = 'https://www.gntai.net';
    }

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, 'main header.entry-header h1');
        return new Manga(this, uri.pathname, data[0].textContent.trim());
    }

    // the pages of the list are read until one has no entry (or only the entries of the one before)
    async _getMangas() {
        let mangaList = [];
        let previous = '';
        for (let page = 1; ; page++) {
            let mangas = await this._getMangasFromPage(page);
            let current = mangas.map((manga) => manga.id).join('\n');
            if (mangas.length === 0 || current === previous) {
                break;
            }
            previous = current;
            mangaList.push(...mangas);
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        let request = new Request(new URL(`/page/${page}/`, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, 'main article div.chapter-thumb > a');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.title.trim(),
            };
        });
    }

    async _getChapters(manga) {
        return [Object.assign({ language: '' }, manga)];
    }

    async _getPages(chapter) {
        let request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        return await this.fetchRegex(request, /['"]page_image['"]\s*:\s*['"]([^'"]+)['"]/g);
    }
}

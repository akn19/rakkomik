import WordPressMadara from './templates/WordPressMadara.mjs';

export default class DragonTranslation extends WordPressMadara {
    constructor() {
        super();
        super.id = 'dragontranslation';
        super.label = 'DragonTranslation';
        this.tags = ['webtoon', 'hentai', 'spanish'];
        this.url = 'https://dragontranslation.org';
        // the website hashes the classes of its theme: the entries are the links around a cover
        this.queryMangas = 'a:has(source.wp-post-image)';
        this.queryPages = 'source.wp-manga-chapter-img';
    }

    async _getMangasFromPage(page) {
        const request = this._createMangaRequest(page);
        const data = await this.fetchDOM(request, this.queryMangas);
        return data.map((element) => ({
            id: this.getRootRelativeOrAbsoluteLink(element, request.url),
            title: (element.title || element.text).trim(),
        }));
    }

    // the page of a manga has its chapters as JSON: {"mangaId":…,"items":[{"name","url","ago"}]}
    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const scripts = await this.fetchDOM(request, 'script[type="application/json"]');
        const script = scripts.find((element) => element.textContent.includes('mangaId'));
        if (!script) {
            throw new Error('The list of chapters was not found on the page of the manga!');
        }
        return JSON.parse(script.textContent).items.map((item) => ({
            id: this.getRootRelativeOrAbsoluteLink(item.url, request.url),
            title: item.name.trim(),
        }));
    }
}

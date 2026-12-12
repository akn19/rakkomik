import WordPressMadara from './templates/WordPressMadara.mjs';

export default class DoujinZa extends WordPressMadara {
    constructor() {
        super();
        super.id = 'doujinza';
        super.label = 'DoujinZa';
        this.tags = ['webtoon', 'thai', 'hentai'];
        this.url = 'https://doujinza.com';
        this.mangaSubString = 'doujin';
    }

    async _getMangasFromPage(page) {
        const mangas = await super._getMangasFromPage(page);
        // the stored mangas are /doujin/<slug>, and some entries link to the only chapter of a manga
        return mangas.map((manga) => ({
            ...manga,
            id: manga.id.startsWith('/') ? manga.id.split('/').slice(0, 3).join('/') : manga.id,
        }));
    }
}

import VerComicsPorno from './VerComicsPorno.mjs';

export default class VerMangasPorno extends VerComicsPorno {
    constructor() {
        super();
        super.id = 'vermangasporno';
        super.label = 'VerMangasPorno';
        this.tags = ['hentai', 'spanish'];
        this.url = 'https://vermangasporno.com';
        // the mangas of the website are listed under their own section (the comics of VerComicsPorno under another one)
        this.path = '/manga-hentai-xxx/page/';
    }
}

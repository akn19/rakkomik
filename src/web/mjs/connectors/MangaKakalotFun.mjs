import { MangaHubMirror } from './MangaFoxFun.mjs';

// a mirror of MangaHub (see MangaFoxFun.mjs)
export default class MangaKakalotFun extends MangaHubMirror {
    constructor() {
        super();
        super.id = 'mangakakalotfun';
        super.label = 'MangaKakalotFun';
        this.tags = ['manga', 'webtoon', 'english'];
        this.url = 'https://mangakakalot.fun';

        this.path = 'mn01';
    }
}

import { MangaHubMirror } from './MangaFoxFun.mjs';

// a mirror of MangaHub (see MangaFoxFun.mjs)
export default class MangaOnlineFun extends MangaHubMirror {
    constructor() {
        super();
        super.id = 'mangaonlinefun';
        super.label = 'MangaOnlineFun';
        this.tags = ['manga', 'webtoon', 'english'];
        this.url = 'https://mangaonline.fun';

        this.path = 'm02';
    }
}

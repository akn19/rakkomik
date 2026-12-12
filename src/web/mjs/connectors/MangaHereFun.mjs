import { MangaHubMirror } from './MangaFoxFun.mjs';

// a mirror of MangaHub (see MangaFoxFun.mjs)
export default class MangaHereFun extends MangaHubMirror {
    constructor() {
        super();
        super.id = 'mangaherefun';
        super.label = 'MangaHereFun';
        this.tags = ['manga', 'english'];
        this.url = 'https://mangahere.onl';

        this.path = 'mh01';
    }
}

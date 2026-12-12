import { MangaHubMirror } from './MangaFoxFun.mjs';

// a mirror of MangaHub (see MangaFoxFun.mjs)
export default class MangaReaderSite extends MangaHubMirror {
    constructor() {
        super();
        super.id = 'mangareadersite';
        super.label = 'MangaReaderSite';
        this.tags = ['manga', 'english'];
        this.url = 'https://mangareader.site';

        this.path = 'mr01';
    }
}

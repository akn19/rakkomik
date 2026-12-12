import WordPressMadara from './templates/WordPressMadara.mjs';

export default class WebtoonHatti extends WordPressMadara {
    constructor() {
        super();
        super.id = 'webtoonhatti';
        super.label = 'Webtoon Hatti';
        this.tags = ['webtoon', 'turkish'];
        this.url = 'https://webtoonhatti.club';
        this.listMode = 'archive';
        this.mangaSubString = 'webtoon';
        // the reader holds fake images in page breaks that it hides
        this.queryPages =
            'div.page-break:not([style*="display:"]):not([style*="visibility:"]) source';
    }
}

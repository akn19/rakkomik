import MangaReaderCMS from './templates/MangaReaderCMS.mjs';

// Read as the Manga18 multisrc of Keiyoushi reads it (Manga18.Club)
export default class MangaEighteenClub extends MangaReaderCMS {
    constructor() {
        super();
        super.id = 'manga18-club';
        super.label = 'Manga18.club';
        this.tags = ['webtoon', 'hentai', 'english'];
        this.url = 'https://manga18.club';

        this.queryChapters = 'div.chapter_box .item';
        this.queryTitleForURI = 'div.detail_name > h1, .detail_name h1';
        this.language = 'en';
    }

    // the website is read with plain requests (an anti-bot check on the way is handled by them): no window is needed
    async _initializeConnector() {}

    async _getMangas() {
        return this._getMangasFromPages(
            (page) => new URL(`/list-manga/${page}`, this.url),
            'div.story_item div.mg_info > div.mg_name a',
            (anchor) => ({
                id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                title: anchor.textContent.trim(),
            }),
            '.pagination > li:last-child:not(.active)',
        );
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, this.queryChapters);
        return data
            .map((item) => item.querySelector('a'))
            .filter(Boolean)
            .map((anchor) => ({
                id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                title:
                    anchor.textContent.replace(manga.title, '').trim() || anchor.textContent.trim(),
                language: this.language,
            }));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const scripts = await this.fetchDOM(request, 'script:not([src])');
        const script = scripts.find((element) => element.textContent.includes('slides_p_path'));
        if (!script) {
            throw new Error('The list of the images of the chapter was not found!');
        }
        // `var slides_p_path = ["<Base64 of a link>", ...,];`
        return script.textContent
            .split('slides_p_path')[1]
            .split('[')[1]
            .split(']')[0]
            .split(',')
            .map((entry) => entry.replace(/["'\s]/g, ''))
            .filter(Boolean)
            .map((encoded) => new URL(atob(encoded), this.url).href);
    }
}

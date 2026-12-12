import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * VerComicsPorno, as the VCPVMP extension of Keiyoushi reads it (the theme VerComics); base for VerMangasPorno, which
 * differs in the path of its list.
 */
export default class VerComicsPorno extends Connector {
    constructor() {
        super();
        super.id = 'vercomicsporno';
        super.label = 'VerComicsPorno';
        this.tags = ['porn', 'spanish'];
        this.url = 'https://vercomicsporno.com';

        // VerMangasPorno lists its mangas under its own path (Keiyoushi: manga-hentai-xxx)
        this.path = '/sex-comixxx/page/';
        // the cards of the list, without the pinned ones and the section of random picks
        this.querySections = 'section.pp-section';
        this.queryRandomSection = '.pp-random-more';
        this.queryMangas = 'article.pp-card:not(.pp-card-pinned) a.pp-card-link';
        this.queryMangaTitle = 'h3.pp-card-title';
        this.queryNextPage = 'a.next.page-numbers';
        this.queryTitle = 'article.pp-single h1.pp-single-title, h1.pp-single-title';
        this.queryPages = 'div.pp-comic-content source';
    }

    async _getMangaFromURI(uri) {
        let request = new Request(uri, this.requestOptions);
        let data = await this.fetchDOM(request, this.queryTitle);
        return new Manga(this, uri.pathname, data[0].textContent.trim());
    }

    async _getMangas() {
        let mangaList = [];
        for (let page = 1, run = true; run; page++) {
            let request = new Request(this.url + this.path + page, this.requestOptions);
            let dom = await this.fetchDOM(request);
            let sections = [...dom.querySelectorAll(this.querySections)].filter(
                (section) => !section.querySelector(this.queryRandomSection),
            );
            let cards = sections.flatMap((section) => [
                ...section.querySelectorAll(this.queryMangas),
            ]);
            let mangas = cards.map((element) => {
                let title = element.querySelector(this.queryMangaTitle) || element;
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                    title: title.textContent.trim(),
                };
            });
            mangaList.push(...mangas);
            run = mangas.length > 0 && !!dom.querySelector(this.queryNextPage);
        }
        return mangaList;
    }

    async _getChapters(manga) {
        return [
            {
                id: manga.id,
                title: manga.title,
                language: '',
            },
        ];
    }

    async _getPages(chapter) {
        let request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, this.queryPages);
        return data.map((image) => this.getAbsolutePath(this._imageSource(image), request.url));
    }

    // the address of an image, also when it is loaded later (in the order of the theme VerComics of Keiyoushi)
    _imageSource(image) {
        for (let attribute of ['data-src', 'data-lazy-src']) {
            if (image.hasAttribute(attribute)) {
                return image.getAttribute(attribute);
            }
        }
        if (image.hasAttribute('srcset')) {
            // the last one in the order of the text, as Keiyoushi takes it
            let address = image
                .getAttribute('srcset')
                .split(' ')
                .filter((part) => /^https?:\/\/\S+$/.test(part))
                .sort()
                .pop();
            if (address) {
                return address;
            }
        }
        return image.getAttribute('data-cfsrc') || image.getAttribute('src');
    }
}

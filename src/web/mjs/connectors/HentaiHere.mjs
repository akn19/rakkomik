import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * HentaiHere, as the HentaiHere extension of Keiyoushi reads the redesigned website (src/en/hentaihere of
 * keiyoushi/extensions-source, 2026-12): a manga is /doujinshi/<id>, /original/<id> or /imageset/<id> (the old /m/<id>
 * is /doujinshi/<id> now), its chapters are the options of #preview-chapter (data-read: the reader), the reader names
 * its images in the JSON of script[data-reader-data].
 */
export default class HentaiHere extends Connector {
    constructor() {
        super();
        super.id = 'hentaihere';
        super.label = 'HentaiHere';
        this.tags = ['hentai', 'english'];
        this.url = 'https://hentaihere.com';
    }

    canHandleURI(uri) {
        return /^https?:\/\/(www\.)?hentaihere\.com$/.test(uri.origin);
    }

    // the links of the old website (/m/<id>) lead to /doujinshi/<id>
    _mangaPath(path) {
        return path.replace(/^\/m\/(\d+)\/?$/, '/doujinshi/$1');
    }

    async _getMangaFromURI(uri) {
        const id = this._mangaPath(uri.pathname);
        const data = await this.fetchDOM(
            new Request(new URL(id, this.url), this.requestOptions),
            'h1#book-title',
        );
        return new Manga(this, id, data[0].textContent.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const uri = new URL(
                '/browse/alphabetical' + (page > 1 ? '/page-' + page : ''),
                this.url,
            );
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            const mangas = [...dom.querySelectorAll('article.card[data-card]')]
                .map((card) => [card.querySelector('a'), card.querySelector('h3')])
                .filter(([link, title]) => link && title)
                .map(([link, title]) => ({
                    id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                    title: title.textContent.trim(),
                }));
            mangaList.push(...mangas);
            run = mangas.length > 0 && !!dom.querySelector('a[rel="next"]');
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const uri = new URL(this._mangaPath(manga.id), this.url);
        const data = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            '#preview-chapter option',
        );
        return data
            .filter((option) => option.dataset.read)
            .map((option) => ({
                id: this.getRootRelativeOrAbsoluteLink(option.dataset.read, uri.href),
                title: option.textContent
                    .trim()
                    .replace(/\(latest\)$/, '')
                    .trim(),
                language: 'en',
            }));
    }

    async _getPages(chapter) {
        const data = await this.fetchDOM(
            new Request(new URL(chapter.id, this.url), this.requestOptions),
            'script[data-reader-data]',
        );
        if (!data.length) {
            throw new Error('The reader of this chapter names no images!');
        }
        return JSON.parse(data[0].textContent).images;
    }
}

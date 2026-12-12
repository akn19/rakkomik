import WordPressMadara from './templates/WordPressMadara.mjs';
import Manga from '../engine/Manga.mjs';

export default class Toonily extends WordPressMadara {
    constructor() {
        super();
        super.id = 'toonily';
        super.label = 'Toonily';
        this.tags = ['webtoon', 'hentai', 'english'];
        this.url = 'https://toonily.com';
        this.listMode = 'archive';
        this.mangaSubString = 'serie';
        this.chapterMode = 'ajax';

        this.queryTitleForURI = 'div.site-content div.post-title';
        // the website leaves the mature series out of its pages without this cookie (admin-ajax ignores it)
        this.requestOptions.headers.set('x-cookie', 'toonily-mature=1');
        this.requestOptions.headers.set('x-referer', this.url);
    }

    // the series moved from /webtoon/ to /serie/: the mangas and chapters stored before keep their old links
    _withCurrentPath(id) {
        return String(id).replace(
            /^((?:https?:\/\/[^/]+)?)\/webtoon\//,
            `$1/${this.mangaSubString}/`,
        );
    }

    async _getChapters(manga) {
        return super._getChapters({ ...manga, id: this._withCurrentPath(manga.id) });
    }

    async _getPages(chapter) {
        return super._getPages({ ...chapter, id: this._withCurrentPath(chapter.id) });
    }

    async _getMangaFromURI(uri) {
        const request = new Request(new URL(uri), this.requestOptions);
        const data = await this.fetchDOM(request, this.queryTitleForURI);
        const element = [...data].pop();
        [...element.querySelectorAll('span.manga-title-badges')].forEach((bloat) => {
            if (bloat.parentElement) {
                bloat.parentElement.removeChild(bloat);
            }
        });
        const title = (element.content || element.textContent).trim();
        return new Manga(this, uri, title);
    }
}

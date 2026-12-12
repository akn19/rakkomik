import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Sakura Manga (mangasakura.com), as HaruNeko reads it (SakuraManga.ts; Keiyoushi has no extension for it): the list
 * is /japanese-manga-list/?lcp_page0=<n>, a manga /p-<slug>/ with its chapters, a chapter has its images in the post.
 */
export default class SakuraManga extends Connector {
    constructor() {
        super();
        super.id = 'sakuramanga';
        super.label = 'Sakura Manga';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://mangasakura.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [title] = await this.fetchDOM(request, 'div#content div.archive-title');
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const uri = new URL('/japanese-manga-list/?lcp_page0=' + page, this.url);
            const data = await this.fetchDOM(
                new Request(uri, this.requestOptions),
                'ul#lcp_instance_0 li a',
                3,
            );
            const mangas = data.map((element) => ({
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.textContent.trim(),
            }));
            // a page after the last one may repeat the last one
            const last = mangaList[mangaList.length - 1];
            run = mangas.length > 0 && (!last || last.id !== mangas[mangas.length - 1].id);
            if (run) {
                mangaList.push(...mangas);
            }
        }
        const seen = new Set();
        return mangaList.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div.chap-list a');
        return data.map((element) => ({
            id: this.getRootRelativeOrAbsoluteLink(element, this.url),
            title: element.textContent.trim(),
            language: '',
        }));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div.entry-content p source');
        return data
            .map((image) => image.dataset.src || image.getAttribute('src'))
            .filter(Boolean)
            .map((link) => this.getAbsolutePath(link, request.url));
    }
}

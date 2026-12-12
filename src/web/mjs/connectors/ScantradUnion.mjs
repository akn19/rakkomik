import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Scantrad Union (WordPress): /projets/ lists every project on one page, a project page lists its chapters with a
 * button to the reader, and the reader shows the images of the chapter in #webtoon.
 */
export default class ScantradUnion extends Connector {
    constructor() {
        super();
        super.id = 'scantradunion';
        super.label = 'Scantrad Union';
        this.tags = ['manga', 'webtoon', 'french'];
        this.url = 'https://scantrad-union.com';
        this.language = 'fr';
    }

    formatTitle(text) {
        return text
            .trim()
            .replace(/^\[Partenaire\]/, '')
            .trim();
    }

    async _getMangas() {
        const request = new Request(this.url + '/projets/', this.requestOptions);
        const data = await this.fetchDOM(request, 'a.index-top3-a');
        const mangas = data
            .map((element) => {
                const title = element.querySelector('.index-top3-title');
                return title
                    ? {
                          id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                          title: this.formatTitle(title.textContent),
                      }
                    : undefined;
            })
            .filter(Boolean);
        return mangas.length > 0 ? mangas : this._getMangasFromPages();
    }

    // the paginated list of the series (/manga/page/<n>/), in case the page of the projects shows none
    async _getMangasFromPages() {
        const mangas = [];
        for (let page = 1, run = true; run; page++) {
            const request = new Request(`${this.url}/manga/page/${page}/`, this.requestOptions);
            const data = await this.fetchDOM(request, 'main article div.entry-post > h2 > a');
            mangas.push(
                ...data.map((element) => ({
                    id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                    title: this.formatTitle(element.textContent),
                })),
            );
            run = data.length > 0;
        }
        return mangas;
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, '.links-projects li');
        return data
            .map((element) => {
                const number = element.querySelector('.chapter-number');
                const name = element.querySelector('.chapter-name');
                const buttons = [...element.querySelectorAll('.btnlel[href]')];
                // the reader rather than a download
                const link =
                    buttons.find((button) =>
                        new URL(button.getAttribute('href'), request.url).pathname.startsWith(
                            '/read/',
                        ),
                    ) || buttons[0];
                if (!link) {
                    return undefined;
                }
                const title = [
                    number ? number.textContent.trim().replace(/^#/, '').trim() : '',
                    name ? name.textContent.trim() : '',
                ]
                    .filter(Boolean)
                    .join(' - ');
                return {
                    id: this.getRootRelativeOrAbsoluteLink(link, request.url),
                    title,
                };
            })
            .filter(Boolean);
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, '#webtoon a source');
        const pages = data
            .map((image) => image.getAttribute('data-src') || image.getAttribute('src'))
            .filter((link) => link && link.trim())
            .map((link) => new URL(link.trim(), request.url).href);
        return pages.length > 0 ? [...new Set(pages)] : this._getPagesFromReader(request);
    }

    // the reader can also build its images by script, from the data of the chapter (`obj`)
    async _getPagesFromReader(request) {
        const script = `
            new Promise(async (resolve, reject) => {
                try {
                    let imagesData = obj.images;
                    if (!imagesData) {
                        const response = await fetch(obj.images_url);
                        imagesData = await response.json();
                    }
                    const [, , mangaSlug] = location.pathname.split('/');
                    resolve(imagesData.map(img => location.origin + '/wp-manga/' + mangaSlug + '_' + img.manga_id + '/ch_' + img.chapter_number + '/' + img.image_name));
                } catch (error) {
                    reject(error);
                }
            });
        `;
        return Engine.Request.fetchUI(request, script);
    }

    async _getMangaFromURI(uri) {
        // a link to the reader (/read/<slug>/...) or a bare slug leads to the page of the series
        const path = uri.pathname.split('/').filter(Boolean);
        let mangaPath = uri.pathname;
        if (path[0] === 'read' && path.length >= 2) {
            mangaPath = `/manga/${path[1]}/`;
        } else if (path.length === 1 && path[0] !== 'manga' && path[0] !== 'projets') {
            mangaPath = `/manga/${path[0]}/`;
        }
        const request = new Request(new URL(mangaPath, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, '.projet-description h2');
        return new Manga(this, mangaPath, this.formatTitle(data[0].textContent));
    }
}

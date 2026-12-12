import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class MangaShip extends Connector {
    constructor() {
        super();
        super.id = 'mangaship';
        super.label = 'Manga Ship';
        this.tags = ['manga', 'webtoon', 'turkish'];
        // the website is called Manga Bahçesi since it moved
        this.url = 'https://mangabahcesi.com';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [data] = await this.fetchDOM(request, 'ul.breadcrumb li:last-of-type');
        return new Manga(this, uri.pathname, data.textContent.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const mangas = await this._getMangasFromPage(page);
            // a page after the last one may repeat the last page instead of being empty
            const last = mangaList[mangaList.length - 1];
            if (mangas.length > 0 && (!last || last.id !== mangas[mangas.length - 1].id)) {
                mangaList.push(...mangas);
            } else {
                run = false;
            }
        }
        return mangaList.filter(
            (manga, index) => mangaList.findIndex((other) => other.id === manga.id) === index,
        );
    }

    async _getMangasFromPage(page) {
        const uri = new URL('/Tr/Mangalar', this.url);
        uri.searchParams.set('page', page);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.products div.zaman a');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: element.title.trim(),
            };
        });
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const request = new Request(uri, this.requestOptions);
        // the links without a script lead to chapters that only the mobile app shows
        const data = await this.fetchDOM(request, 'div.plylist-single-content > a[onclick]');
        return data
            .map((element) => {
                const link = (
                    element.getAttribute('onclick').match(/location\.href='(.*?)'/) || []
                )[1];
                return link
                    ? {
                          id: this.getRootRelativeOrAbsoluteLink(link, request.url),
                          title: element.text.trim(),
                      }
                    : undefined;
            })
            .filter(Boolean);
    }

    async _getPages(chapter) {
        // every image address is decrypted by the website for the id of the image and the token of the page
        const script = `
            new Promise((resolve, reject) => {
                setTimeout(async () => {
                    try {
                        const matches = document.body.innerHTML.matchAll(/{\\s*"id":\\s*'([^,]+)',\\s*"token"/gm);
                        const token = getTokenValue();
                        const parameters = [...matches].map((match) => ({ id: match[1], token }));
                        const images = await Promise.all(parameters.map((parameter) => $.post('/PartialView/SifreCoz', parameter)));
                        resolve(images.map((image) => new URL(image, window.location.origin).href));
                    } catch (error) {
                        reject(error);
                    }
                }, 500);
            });
        `;
        const uri = new URL(chapter.id, this.url);
        const request = new Request(uri, this.requestOptions);
        return Engine.Request.fetchUI(request, script);
    }
}

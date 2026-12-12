import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Kuaikanmanhua, as the extension of Keiyoushi (src/zh/kuaikanmanhua) and HaruNeko read it: the list from the pages of
 * /tag/0, the chapters and the images from the Nuxt state of a page (`__NUXT__`, a script that only a browser can run,
 * hence the window). The images of a chapter are on /webs/comic-next/<id> now, the chapter stays /web/comic/<id>.
 */
export default class Kuaikanmanhua extends Connector {
    constructor() {
        super();
        super.id = 'kuaikanmanhua';
        super.label = 'Kuaikanmanhua';
        this.tags = ['manga', 'chinese'];
        this.url = 'https://www.kuaikanmanhua.com';
        this.list = '/tag/0';
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:m\.|www\.)?kuaikanmanhua\.com$/.test(uri.origin);
    }

    // `/web/topic/<id>` of the website, or `/mobile/<id>/...` of its mobile one (Keiyoushi)
    async _getMangaFromURI(uri) {
        const mobile = uri.pathname.match(/^\/mobile\/(\d+)/);
        const id = mobile ? `/web/topic/${mobile[1]}` : uri.pathname;
        const request = new Request(new URL(id, this.url), this.requestOptions);
        const dom = await this.fetchDOM(request);
        const heading = dom.querySelector('div.TopicList h3.title');
        const title = heading
            ? heading.textContent
            : dom.querySelector('head title').textContent.split('|')[0];
        return new Manga(this, id, title.trim());
    }

    async _getMangas() {
        let mangaList = [];
        const request = new Request(new URL(this.list, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'ul.pagination li:nth-last-child(2) a');
        const pageCount = parseInt(data[0].text.match(/\d+/)[0]);
        for (let page = 1; page <= pageCount; page++) {
            const mangas = await this._getMangasFromPage(page);
            mangaList.push(...mangas);
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        const uri = new URL(this.list + '?page=' + page, this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.tagContent div a', 5);
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                title: element.text.trim(),
            };
        });
    }

    async _getChapters(manga) {
        const script = `
            new Promise(resolve => {
                const data = __NUXT__.data[0];
                resolve((data.comicList || data.comics).map(comic => ({
                    id: '/web/comic/' + comic.id,
                    title: comic.title.trim(),
                })).reverse());
            });
        `;
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        return Engine.Request.fetchUI(request, script);
    }

    async _getPages(chapter) {
        // the larger image where there is one (Keiyoushi)
        const script = `
            new Promise(resolve => {
                const data = __NUXT__.data[0];
                const info = data.res ? data.res.data.comic_info : data.comicInfo;
                resolve((info.comic_images || info.comicImages).map(image => image.url1280 || image.url));
            });
        `;
        const uri = new URL(chapter.id.replace('/web/comic/', '/webs/comic-next/'), this.url);
        return Engine.Request.fetchUI(new Request(uri, this.requestOptions), script);
    }
}

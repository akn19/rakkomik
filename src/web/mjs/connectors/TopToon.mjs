import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// TOPTOON (toptoon.com), as HaruNeko reads it (TopToon.ts); the extensions of Keiyoushi are for other TOPTOON websites.
export default class TopToon extends Connector {
    constructor() {
        super();
        super.id = 'toptoon';
        super.label = 'TOPTOON (탑툰)';
        this.tags = ['webtoon', 'korean'];
        this.url = 'https://toptoon.com';
        this.links = {
            login: 'https://toptoon.com/login',
        };
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'div.ep_comic_info span.comic_tit span');
        return new Manga(this, uri.pathname, data[0].textContent.trim());
    }

    /*
     * The page /hashtag loads every webtoon from a JSON file and filters it: the file itself also holds webtoons that
     * are not shown (HaruNeko), so the list is the filtered one of the page.
     */
    async _getMangas() {
        const script = `
            new Promise((resolve, reject) => {
                setTimeout(() => {
                    try {
                        resolve(HashTag.list.comic.map(({ meta }) => ({
                            id: meta.comicsListUrl,
                            title: meta.title.trim(),
                        })));
                    } catch (error) {
                        reject(error);
                    }
                }, 500);
            });
        `;
        const request = new Request(new URL('/hashtag', this.url), this.requestOptions);
        return Engine.Request.fetchUI(request, script);
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div.eplist ul a.episode-items');
        return data.map((element) => {
            let title = element.querySelector('p.ep_title').textContent.trim();
            const subtitle = element.querySelector('p.ep_stitle');
            title +=
                subtitle && subtitle.textContent.trim() != ''
                    ? ' - ' + subtitle.textContent.trim()
                    : '';
            return {
                id: `/comic/ep_view/${element.dataset.comicId}/${element.dataset.episodeId}`,
                title: title,
            };
        });
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div#viewerContentsWrap source.document_img');
        return data.map((element) =>
            this.getAbsolutePath(element.dataset.src || element, request.url),
        );
    }
}

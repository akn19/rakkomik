import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * SenManga (www.senmanga.com), a multilingual website apart from raw.senmanga.com (RawSenManga), as HaruNeko reads it
 * (SenManga.ts; Keiyoushi has no extension for it): the list, a manga and its chapters come from /api/, the images of a
 * chapter from the Next.js data of its page, loaded through the image proxy of the website. The reader shows the
 * images only with the cookie `viewer=1`.
 */
export default class SenManga extends Connector {
    constructor() {
        super();
        super.id = 'senmanga';
        super.label = 'SenManga';
        this.tags = ['manga', 'multi-lingual'];
        this.url = 'https://www.senmanga.com';
        this.links = {
            login: 'https://www.senmanga.com/login',
        };
        this.requestOptions.headers.set('x-referer', this.url + '/');
        this.requestOptions.headers.set('x-origin', this.url);
        this.requestOptions.headers.set('x-cookie', 'viewer=1');
    }

    get icon() {
        return '/img/connectors/rawsenmanga';
    }

    async _api(path) {
        return this.fetchJSON(
            new Request(new URL('/api/' + path, this.url), this.requestOptions),
            3,
        );
    }

    async _getMangaFromURI(uri) {
        // /title/<id>
        const id = uri.pathname.split('/').filter(Boolean).pop();
        const { data } = await this._api('title/' + encodeURIComponent(id));
        return new Manga(this, data.id, data.title.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let offset = 0, run = true; run; offset += 100) {
            const { success, data } = await this._api('search?limit=100&offset=' + offset);
            const mangas = success
                ? data.map((manga) => ({ id: manga.id, title: manga.title.trim() }))
                : [];
            mangaList.push(...mangas);
            run = mangas.length > 0;
            // the API answers 500 when it is asked too fast (HaruNeko waits as long)
            await this.wait(500);
        }
        const seen = new Set();
        return mangaList.filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const { success, data } = await this._api(
            'title/' + encodeURIComponent(manga.id) + '/chapters',
        );
        return !success
            ? []
            : data
                  // chapters published elsewhere (e.g. the English ones on MANGA Plus) have no pages here
                  .filter((chapter) => chapter.externalUrl == null)
                  .map((chapter) => ({
                      id: '/read/' + chapter.id,
                      title: `${chapter.full_title.trim()} (${chapter.language.code})`,
                      language: chapter.language.code,
                  }))
                  .reverse();
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const [script] = await this.fetchDOM(request, 'script#__NEXT_DATA__');
        const { pageProps } = JSON.parse(script.textContent).props;
        return pageProps.chapter.pageList.url.map((link) => {
            const proxy = new URL('/api/proxy', this.url);
            proxy.searchParams.set('imageUrl', link);
            return proxy.href;
        });
    }
}

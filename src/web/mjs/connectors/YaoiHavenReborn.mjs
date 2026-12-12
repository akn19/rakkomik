import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class YaoiHavenReborn extends Connector {
    constructor() {
        super();
        super.id = 'yaoihavenreborn';
        super.label = 'Yaoi Haven Reborn';
        this.tags = ['hentai', 'english', 'japanese'];
        this.url = 'https://yaoihavenreborn.com';
        this.links = {
            login: 'https://yaoihavenreborn.com/accounts/login',
        };
    }

    canHandleURI(uri) {
        return /^(www\.)?yaoihavenreborn\.com$/.test(uri.hostname);
    }

    // the pages of a doujinshi end with a slash (the stored ids do not)
    _pathOf(id) {
        return id.endsWith('/') ? id : id + '/';
    }

    async _getMangaFromURI(uri) {
        const [directory, slug] = uri.pathname.split('/').filter(Boolean);
        if (directory !== 'doujinshi' || !slug) {
            throw new Error('Only doujins are supported, galleries cannot be downloaded!');
        }
        const id = `/doujinshi/${slug}`;
        const request = new Request(new URL(this._pathOf(id), this.url), this.requestOptions);
        const dom = await this.fetchDOM(request, undefined, 3);
        const heading = dom.querySelector('h1.text-h5');
        const meta = dom.querySelector('meta[property="og:title"]');
        const title = heading ? heading.textContent : meta.content;
        return new Manga(this, id, title.trim());
    }

    async _getMangas() {
        const mangaList = [];
        for (let page = 1, run = true; run; page++) {
            const { mangas, pages } = await this._getMangasFromPage(page);
            mangaList.push(...mangas);
            run = mangas.length > 0 && page < pages;
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        // the website lists its doujinshi by upload date, only as the data of a script of the page (written by Django's escapejs)
        const uri = new URL('/doujinshi/', this.url);
        if (page > 1) {
            uri.searchParams.set('page', page);
        }
        const request = new Request(uri, this.requestOptions);
        const dom = await this.fetchDOM(request, undefined, 3);
        const script = [...dom.querySelectorAll('script')]
            .map((element) => element.textContent)
            .find((text) => text.includes('doujinshi: ['));
        if (!script) {
            return { mangas: [], pages: 0 };
        }
        const list = script.split('doujinshi: [').slice(1).join('doujinshi: [').split('pages:')[0];
        const mangas = [...list.matchAll(/\{[^{}]*\}/g)]
            .map(([entry]) => {
                const fields = Object.fromEntries(
                    [...entry.matchAll(/(\w+): '((?:[^'\\]|\\.)*)'/g)].map(([, name, value]) => [
                        name,
                        this._unescape(value),
                    ]),
                );
                return {
                    id: `/doujinshi/${fields.slug}`,
                    title: (fields.name || fields.slug || '').trim(),
                };
            })
            .filter((manga) => !manga.id.endsWith('/undefined'));
        const pages = parseInt((script.match(/\bpages: (\d+),/) || [])[1]) || page;
        return { mangas, pages };
    }

    _unescape(text) {
        return text.replace(/\\(u[0-9A-Fa-f]{4}|.)/g, (_, escaped) =>
            escaped.length === 5 ? String.fromCharCode(parseInt(escaped.slice(1), 16)) : escaped,
        );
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
        const uri = new URL(this._pathOf(chapter.id), this.url);
        const request = new Request(uri, this.requestOptions);
        const data = await this.fetchDOM(request, 'v-img[src^="/media/doujinshi/"]', 3);
        return data.map((element) => this.getAbsolutePath(element.getAttribute('src'), this.url));
    }
}

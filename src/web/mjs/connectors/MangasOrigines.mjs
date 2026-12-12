import WordPressMadara from './templates/WordPressMadara.mjs';

/*
 * The website runs `child-origines`, a child theme of Madara whose catalogue and chapters were rewritten; only the
 * reader is still the one of Madara (as the Origines theme of Keiyoushi reads it). Its series live under /oeuvre/, older
 * ones under /catalogues/.
 */
export default class MangasOrigines extends WordPressMadara {
    constructor() {
        super();
        super.id = 'mangasorigines';
        super.label = 'Mangas Origines';
        this.tags = ['manga', 'webtoons', 'french'];
        this.url = 'https://mangas-origines.fr';
        this.mangaSubString = 'oeuvre';

        this.queryPages = 'div.reading-content source.wp-manga-chapter-img';
        this.queryTitleForURI = 'h1.ori-sr-title';
    }

    // the slug of a series in its address, also in one of its old addresses (/catalogues/<slug>/)
    _slug(id) {
        return new URL(id, this.url).pathname
            .split('/')
            .filter((segment) => segment && !['oeuvre', 'catalogues'].includes(segment))[0];
    }

    _post(uri, form) {
        const request = new Request(uri, {
            ...this.requestOptions,
            method: 'POST',
            body: form.toString(),
            headers: new Headers(this.requestOptions.headers),
        });
        request.headers.set('content-type', 'application/x-www-form-urlencoded');
        request.headers.set('x-requested-with', 'XMLHttpRequest');
        request.headers.set('x-referer', this.url + '/');
        return request;
    }

    // the catalogue renders only its first entries in the page; its pages come from this action of the theme
    async _getMangas() {
        const mangaList = [];
        const seen = new Set();
        for (let page = 1, more = true; more; page++) {
            const form = new URLSearchParams({
                action: 'madara_child_catalogue',
                s: '',
                genres: '',
                statut: 'tous',
                note: '0',
                origine: '',
                tri: 'recents',
                chmin: '0',
                chmax: '0',
                page: page,
                auteur: '',
                artiste: '',
                annee: '',
            });
            const { data } = await this.fetchJSON(
                this._post(new URL('/wp-admin/admin-ajax.php', this.url), form),
            );
            const cards = [...this.createDOM(data.html || '').querySelectorAll('a.ori-card')];
            const mangas = cards
                .filter((card) => card.querySelector('span.ori-card-title'))
                .map((card) => ({
                    id: `/${this.mangaSubString}/${this._slug(card.getAttribute('href'))}/`,
                    title: card.querySelector('span.ori-card-title').textContent.trim(),
                }))
                .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
            mangaList.push(...mangas);
            more = Boolean(data.more) && mangas.length > 0;
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const uri = new URL(
            `/${this.mangaSubString}/${this._slug(manga.id)}/ajax/chapters/`,
            this.url,
        );
        const rows = await this.fetchDOM(this._post(uri, new URLSearchParams()), 'div.ori-chl-row');
        return rows
            .filter((row) => row.querySelector('a.ori-chl-corps'))
            .map((row) => {
                const link = row.querySelector('a.ori-chl-corps');
                const name = row.querySelector('span.ori-chl-nom') || link;
                return {
                    id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                    title: name.textContent.trim(),
                    language: '',
                };
            });
    }

    // the reader of Madara, always in the list style (Keiyoushi)
    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        uri.searchParams.set('style', 'list');
        return super._getPages({ ...chapter, id: uri.href });
    }
}

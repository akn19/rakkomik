import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

const LIST_SUFFIX = '-mangaliste';
const SPIN_OFF = 'spin-off';
// the main list, which the former connector called "onepiece"
const MAIN_LIST = '/manga/kapitel' + LIST_SUFFIX;
// the languages of the entries that are not in German
const LANGUAGES = { jp: 'Japanisch', eng: 'Englisch' };

/*
 * One Piece Tube has one list per kind (chapters, colored, ...) in the menu of every list page; the spin-off list holds
 * several series, which become a series each here ("/manga/spin-off/<series>"). A list page and a reader page carry their
 * data as JSON in `window.__data`.
 */
export default class OnePieceTube extends Connector {
    constructor() {
        super();
        super.id = 'onepiecetube';
        super.label = 'One Piece Tube';
        this.tags = ['manga', 'german'];
        this.url = 'https://onepiece.tube';
    }

    // links of the former domain lead to the same lists
    canHandleURI(uri) {
        return /^((www\.)?onepiece-tube\.com|onepiece\.tube)$/.test(uri.hostname);
    }

    async _getMangaFromURI(uri) {
        // /manga/<list>[/<series or number>/...]: a chapter link opens its list, a spin-off link its series
        const path = uri.pathname.split('/').filter(Boolean);
        if (path[0] !== 'manga' || path.length < 2) {
            throw new Error(`The link "${uri.href}" is not a list of ${this.label}!`);
        }
        const list = path[1].replace(LIST_SUFFIX, '');
        const mangas = await this._getMangas();
        const manga = mangas.find((entry) => {
            const parts = entry.id.split('/');
            return parts.length > 3
                ? parts[2] === list && (path.length === 2 || parts[3] === path[2])
                : parts[2] === list + LIST_SUFFIX;
        });
        if (!manga) {
            throw new Error(`The link "${uri.href}" is not a list of ${this.label}!`);
        }
        return new Manga(this, manga.id, manga.title);
    }

    async _getMangas() {
        const uri = new URL(`/manga/${SPIN_OFF}${LIST_SUFFIX}`, this.url);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        const data = this.pageData(dom);
        return [...dom.querySelectorAll(`a.dropdown-item[href$="${LIST_SUFFIX}"]`)].flatMap(
            (link) => {
                const slug = new URL(link.getAttribute('href'), uri).pathname
                    .split('/')
                    .pop()
                    .replace(LIST_SUFFIX, '');
                if (slug !== SPIN_OFF) {
                    return [
                        {
                            id: `/manga/${slug}${LIST_SUFFIX}`,
                            title: `One Piece ${link.textContent.trim()}`,
                        },
                    ];
                }
                return data.specials
                    .map((special) => {
                        const entry = data.entries.find((item) => item.specials_id === special.id);
                        const series = entry && this.seriesOf(entry.href);
                        return series
                            ? { id: `/manga/${SPIN_OFF}/${series}`, title: special.name.trim() }
                            : undefined;
                    })
                    .filter(Boolean);
            },
        );
    }

    async _getChapters(manga) {
        const id = manga.id === 'onepiece' ? MAIN_LIST : manga.id;
        const path = id.split('/');
        const series = path[3];
        // a spin-off series has no page of its own: it is a part of the spin-off list
        const list = series ? `/manga/${path[2]}${LIST_SUFFIX}` : id;
        const dom = await this.fetchDOM(new Request(new URL(list, this.url), this.requestOptions));
        const data = this.pageData(dom);
        return data.entries
            .filter(
                (entry) => entry.is_available && (!series || this.seriesOf(entry.href) === series),
            )
            .map((entry) => {
                let title = String(entry.number);
                title += entry.name && entry.name !== '-' ? ` - ${entry.name.trim()}` : '';
                title +=
                    entry.lang && entry.lang !== 'ger'
                        ? ` (${LANGUAGES[entry.lang] || entry.lang})`
                        : '';
                return {
                    id: new URL(entry.href, this.url).pathname,
                    title,
                    language: 'de',
                };
            });
    }

    // an entry that is no longer available only shows a notice
    async _getPages(chapter) {
        const dom = await this.fetchDOM(
            new Request(new URL(chapter.id, this.url), this.requestOptions),
        );
        const data = this.pageData(dom);
        return data && data.chapter ? data.chapter.pages.map((page) => page.url) : [];
    }

    // spin-off links carry their series: /manga/spin-off/<series>/<number>/<page>
    seriesOf(href) {
        return new URL(href, this.url).pathname.split('/')[3];
    }

    // the data of the page: `window.__data = {...};`
    pageData(dom) {
        const script = [...dom.querySelectorAll('script')].find((element) =>
            element.textContent.includes('window.__data'),
        );
        if (!script) {
            return undefined;
        }
        const text = script.textContent;
        const start = text.indexOf('=', text.indexOf('window.__data')) + 1;
        return JSON.parse(text.slice(start).trim().replace(/;$/, ''));
    }
}

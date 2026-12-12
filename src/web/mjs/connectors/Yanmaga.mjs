import SpeedBinb from './templates/SpeedBinb.mjs';
import Manga from '../engine/Manga.mjs';

// the lists that the website adds to a page with a script: insertAdjacentHTML('beforeend', "<html of the list>")
const INSERTED_HTML = /insertAdjacentHTML\(\s*['"]\w+['"],\s*("(?:[^"\\]|\\.)*")/g;

// the number of series of a part of the list, and of episodes of a part of the episodes
const SERIES_PER_PART = 12;
const EPISODES_PER_PART = 150;

/**
 * The value of a string literal of a script. JavaScript allows escapes that JSON does not (\' and \x3c), which are
 * turned into the ones of JSON first.
 * @param {string} literal
 * @returns {string}
 */
function decodeLiteral(literal) {
    const json = literal.replace(/\\(x[0-9a-fA-F]{2}|.)/g, (escape, sequence) => {
        if (sequence === "'") {
            return "'";
        }
        return sequence[0] === 'x' && sequence.length === 3 ? '\\u00' + sequence.slice(1) : escape;
    });
    return JSON.parse(json);
}

/*
 * ヤンマガ (Yanmaga): the series and their episodes come in parts, as scripts that add them to the page; an episode page
 * is the SpeedBinb reader itself (as the extension of Keiyoushi, ja/yanmaga).
 */
export default class Yanmaga extends SpeedBinb {
    constructor() {
        super();
        super.id = 'yanmaga';
        super.label = 'Yanmaga';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://yanmaga.jp';
        this.links = {
            login: 'https://yanmaga.jp/customers/sign-in',
        };
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [data] = await this.fetchDOM(request, '.detailv2-outline-title');
        const id = uri.pathname;
        const title = data.textContent.trim();
        return new Manga(this, id, title);
    }

    /**
     * A part of a list: the answer is a script that adds its HTML to the page.
     * @param {URL} uri
     * @returns {Promise<HTMLElement>}
     */
    async _fetchInserted(uri) {
        const request = new Request(uri, this.requestOptions);
        request.headers.set('X-Requested-With', 'XMLHttpRequest');
        const response = await fetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const script = await response.text();
        const html = [...script.matchAll(INSERTED_HTML)].map((match) => decodeLiteral(match[1]));
        return this.createDOM(html.join(''));
    }

    async _getMangas() {
        const mangas = [];
        const ids = new Set();
        for (let offset = 0, run = true; run; offset += SERIES_PER_PART) {
            const uri = new URL('/comics/series/newer/more', this.url);
            uri.searchParams.set('offset', offset);
            const links = [...(await this._fetchInserted(uri)).querySelectorAll('a.banner-link')];
            for (const link of links) {
                const id = this.getRootRelativeOrAbsoluteLink(link, this.url);
                const title = link.querySelector('.text-wrapper h2');
                if (!ids.has(id) && title) {
                    ids.add(id);
                    mangas.push({ id, title: title.textContent.trim() });
                }
            }
            run = links.length === SERIES_PER_PART;
        }
        return mangas;
    }

    async _getChapters(manga) {
        const chapters = [];
        for (let offset = 0, run = true; run;) {
            const uri = new URL(manga.id.replace(/\/+$/, '') + '/episodes', this.url);
            uri.searchParams.set('offset', offset);
            const episodes = [
                ...(await this._fetchInserted(uri)).querySelectorAll('li.mod-episode-item'),
            ];
            for (const episode of episodes) {
                const link = episode.querySelector('a.mod-episode-link');
                if (!link) {
                    continue;
                }
                // an episode for points, or for members only
                const isLocked =
                    episode.classList.contains('js-modal') ||
                    !!episode.querySelector(
                        '.mod-episode-price:not(:has(.mod-episode-point--free))',
                    );
                const title = episode.querySelector('.mod-episode-title');
                chapters.push({
                    id: new URL(link.getAttribute('href'), this.url).pathname,
                    title: (isLocked ? '🔒 ' : '') + (title ? title.textContent.trim() : ''),
                });
            }
            offset += episodes.length;
            run = episodes.length === EPISODES_PER_PART;
        }
        return chapters;
    }

    async _getPages(chapter) {
        const { dom, location } = await this._fetchReader(new URL(chapter.id, this.url));
        if (dom.querySelector('.ga-rental-modal-sign-up')) {
            throw new Error(`"${chapter.title}" needs a login on ${this.label}.`);
        }
        if (dom.querySelector('.ga-modal-open')) {
            throw new Error(`"${chapter.title}" is rented with points on ${this.label}.`);
        }
        const pages = await this._getPagesFromReaderDocument(dom, location);
        if (pages.length === 0) {
            throw new Error(`"${chapter.title}" is not free on ${this.label}.`);
        }
        return pages;
    }
}

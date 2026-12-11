import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { sha256Hex } from '../engine/Crypto.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

// the pages of the feed of the latest chapters (10 a page) that an update of the list reads at most, three at a time
const FEED_PAGES = 50;
const FEED_BATCH = 3;
// the time before the newest date of the stored list that the feed is read back to
const FEED_MARGIN = 60 * 60 * 1000;

/**
 * The chapters of a page of the feed of the website (RSS of WordPress): the address of each, its title and its date.
 * @param {string} xml
 * @returns {{ link: string, title: string, date: number }[]}
 */
export function feedItems(xml) {
    const text = (item, tag) => {
        const match = new RegExp(
            `<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`,
        ).exec(item);
        return match ? match[1].trim() : '';
    };
    return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => ({
        link: text(item, 'link'),
        title: text(item, 'title'),
        date: Date.parse(text(item, 'pubDate')) || 0,
    }));
}

export default class Bacami extends Connector {
    constructor() {
        super();
        super.id = 'bacami';
        super.label = 'Bacami';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = { url: 'https://bacami.site/', domains: /^https:\/\/v\d+\.bacami\.site$/ };
        this.tags = ['manga', 'indonesian'];
        this.url = 'https://v1.bacami.site';
        this.requestOptions.headers.set('x-referer', this.url);
    }

    async _getMangaFromURI(uri) {
        let id = uri.pathname;
        if (!id.startsWith('/komik/')) {
            let request = new Request(uri, this.requestOptions);
            let data = await this.fetchDOM(request, 'div.breadcrumb a[href*="/komik/"]');
            id = this.getRootRelativeOrAbsoluteLink(data[0], request.url);
        }
        let request = new Request(new URL(id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, '#komik section.manga-content header h1');
        let title = data[0].textContent.replace(/Bahasa Indonesia\s*$/i, '').trim();
        return new Manga(this, id, title);
    }

    /**
     * The list (A-Z), with the dates of the last updates that the website names: its lists have none, only the feed of the
     * latest chapters has them. An update reads the feed back to the newest date of the stored list (FEED_PAGES pages at
     * most, so the first update dates the mangas of the last hundreds of chapters), and keeps the dates it had.
     */
    async _getMangas() {
        const [mangas, stored] = await Promise.all([
            this._getTitles(),
            Engine.Storage.loadMangaList(this.id).catch(() => undefined),
        ]);
        const known = new Map(
            (Array.isArray(stored) ? stored : []).map((manga) => [manga.id, manga.updated || 0]),
        );
        const newest = Math.max(0, ...known.values());
        const dates = await this._datesFromFeed(newest ? newest - FEED_MARGIN : 0, mangas);
        return mangas.map((manga) => {
            const updated = Math.max(known.get(manga.id) || 0, dates.get(manga.id) || 0);
            return updated ? { ...manga, updated } : manga;
        });
    }

    /**
     * The date of the latest chapter of each manga that the feed names since `since` [ms], by the id of the manga: the
     * address of a chapter is the one of its manga with "-chapter-<number>" (or its title is the one of the manga).
     */
    async _datesFromFeed(since, mangas) {
        const ids = new Set(mangas.map((manga) => manga.id));
        const byTitle = new Map(mangas.map((manga) => [manga.title.toLowerCase(), manga.id]));
        const dates = new Map();
        const take = ({ link, title, date }) => {
            let id = null;
            try {
                const slug = new URL(link).pathname
                    .replace(/^\/|\/$/g, '')
                    .replace(/-(?:chapter|ch)-[\w.-]*$/i, '');
                id = ids.has(`/komik/${slug}/`) ? `/komik/${slug}/` : null;
            } catch {
                // no address
            }
            id =
                id ||
                byTitle.get(
                    title
                        .replace(/\s*[–-]?\s*(?:chapter|ch\.?)\s*[\d.]*\s*$/i, '')
                        .trim()
                        .toLowerCase(),
                );
            if (id && date > (dates.get(id) || 0)) {
                dates.set(id, date);
            }
        };
        for (let first = 1; first <= FEED_PAGES; first += FEED_BATCH) {
            const pages = await inParallel(
                pagesFrom(first, Math.min(first + FEED_BATCH - 1, FEED_PAGES)),
                (page) => this._feedPage(page),
                { concurrency: FEED_BATCH, wait: this.wait.bind(this) },
            );
            const items = pages.flat();
            items.forEach(take);
            // the end of the feed, or the chapters that the stored list knows already
            if (
                pages.some((page) => page.length === 0) ||
                items.some((item) => item.date < since)
            ) {
                break;
            }
        }
        return dates;
    }

    async _feedPage(page) {
        const uri = new URL('/feed/', this.url);
        if (page > 1) {
            uri.searchParams.set('paged', page);
        }
        const response = await this._countedFetch(new Request(uri, this.requestOptions));
        // a page after the last one
        if (response.status === 404) {
            return [];
        }
        if (!response.ok) {
            throw new Error(
                `Failed to receive the feed of ${this.label} (status: ${response.status})`,
            );
        }
        return feedItems(await response.text());
    }

    async _getTitles() {
        let request = new Request(new URL('/daftar-komik/', this.url), this.requestOptions);
        let dom = await this.fetchDOM(request);
        let mangaList = [...dom.querySelectorAll('article.daftar-komik ul li a.series')].map(
            (element) => {
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: element.text.trim(),
                };
            },
        );
        // only sections '#', 'A' - 'C' are rendered server side,
        // the remaining letters are lazy loaded through an AJAX endpoint (see 'script#komik-load-more-data')
        let configElement = dom.querySelector('script#komik-load-more-data');
        if (configElement) {
            let config = JSON.parse(configElement.textContent);
            if (config.letters && config.letters.length > 0) {
                let html = await this._fetchLazyKomikList(config.letters, config.exclude || []);
                let lazyDOM = this.createDOM(html);
                [...lazyDOM.querySelectorAll('article.daftar-komik ul li a.series')].forEach(
                    (element) => {
                        mangaList.push({
                            id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                            title: element.text.trim(),
                        });
                    },
                );
            }
        }
        return mangaList;
    }

    async _fetchLazyKomikList(letters, exclude) {
        let lettersStr = JSON.stringify(letters);
        let timeSeed = Math.floor(Date.now() / 1000);
        // proof-of-work required by the endpoint: SHA-256 hash of 'timeSeed_letters_nonce' must start with '0000'
        let nonce = -1;
        let hash = '';
        while (!hash.startsWith('0000') && nonce < 500000) {
            nonce++;
            hash = sha256Hex(timeSeed + '_' + lettersStr + '_' + nonce);
        }
        if (!hash.startsWith('0000')) {
            throw new Error('Failed to solve proof-of-work for manga list!');
        }
        let uri = new URL('/wp-admin/admin-ajax.php', this.url);
        let form = new FormData();
        form.append('action', 'load_more_komik');
        form.append('timeSeed', timeSeed);
        form.append('pow_nonce', nonce);
        form.append('letters', lettersStr);
        form.append('exclude_ids', exclude.join(','));
        let request = new Request(uri, { ...this.requestOptions, method: 'POST', body: form });
        let data = await this.fetchJSON(request);
        if (!data.success) {
            throw new Error('Failed to load remaining manga list!');
        }
        return data.data.html;
    }

    async _getChapters(manga) {
        let request = new Request(new URL(manga.id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request, 'ol.chapter-list > li');
        return data.map((element) => {
            let link = element.querySelector('a.ch-link');
            let raw = link.textContent.trim();
            // e.g. 'One Piece – Chapter 1194' => 'Chapter 1194' (same as tachiyomi extension)
            let title = this._substringAfter(this._substringAfter(raw, '–'), '-').trim() || raw;
            return {
                id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                title: title,
            };
        });
    }

    async _getPages(chapter) {
        let request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        let data = await this.fetchRegex(request, /imageUrls:\s*(\[[\s\S]*?\])/g);
        return JSON.parse(data[0]);
    }

    _substringAfter(text, separator) {
        let index = text.indexOf(separator);
        return index < 0 ? text : text.slice(index + separator.length);
    }
}

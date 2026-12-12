import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * The websites of GroupLe (ReadManga, MintManga, SelfManga, AllHentai) as the "grouple" theme of Keiyoushi reads them:
 * the list from the API of the catalog (the page /list is gone), the chapters from the page of the manga, and the
 * pictures from the arguments of the reader in the page of the chapter (no window needed).
 */
const USER_HASH = /user_hash.+'(.+)'/;
const READER_PICTURES = /\[['"](.*?)['"],['"](.*?)['"],['"](.*?)['"].*?]/g;

export default class ReadManga extends Connector {
    constructor() {
        super();
        super.id = 'readmanga';
        super.label = 'ReadManga';
        this.tags = ['manga', 'russian'];
        this.url = 'https://b.zazaza.me';
        this.links = {
            login: 'https://grouple.co/internal/auth/login',
        };

        this.config = {
            throttle: {
                label: 'Throttle Requests [ms]',
                description:
                    'Enter the timespan in [ms] to delay consecuitive HTTP requests.\nThe website may reject to many consecuitive requests.\nSlightly increase the value when getting 429 errors during manga list update.',
                input: 'numeric',
                min: 0,
                max: 5000,
                value: 500,
            },
        };
    }

    async _getMangaFromURI(uri) {
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        const name = dom.querySelector('.cr-hero-names__main');
        const meta = dom.querySelector('meta[itemprop="name"]');
        const title = name ? name.textContent : meta.content;
        // the manga is the first part of the path, whatever page of it the link shows
        return new Manga(this, '/' + uri.pathname.split('/')[1], title.trim());
    }

    async _getMangas() {
        const first = await this._getMangasFromOffset(0);
        const pages = Math.ceil(first.total / first.limit);
        const rest = await inParallel(
            pagesFrom(1, pages - 1),
            (page) => this._getMangasFromOffset(page * first.limit),
            {
                concurrency: 2,
                perSecond: 1000 / Math.max(this.config.throttle.value, 100),
                wait: this.wait.bind(this),
            },
        );
        return [first, ...rest].flatMap((result) => result.mangas);
    }

    async _getMangasFromOffset(offset) {
        const uri = new URL('/api/catalog/search', this.url);
        uri.searchParams.set('offset', offset);
        uri.searchParams.set('sortType', 'RATING');
        const request = new Request(uri, this.requestOptions);
        request.headers.set('accept', 'application/json, text/plain, */*');
        const data = await this.fetchJSON(request, 3);
        return {
            total: data.total,
            limit: data.limit || 50,
            mangas: data.list.map((item) => ({
                id: '/' + item.elementId.linkName,
                title: item.name.trim(),
            })),
        };
    }

    async _getChapters(manga) {
        const dom = await this.fetchDOM(
            new Request(new URL(manga.id, this.url), this.requestOptions),
        );
        if (
            [...dom.querySelectorAll('.alert.alert-warning')].some((alert) =>
                alert.textContent.includes('Запрещена публикация произведения по копирайту'),
            )
        ) {
            throw new Error('The chapters were removed at the request of the copyright holder.');
        }
        if (this._isBlockedForAnonymous(dom)) {
            throw new Error(
                'The website shows this manga only to readers who are logged in: log in to the website.',
            );
        }
        // the hash of a reader who is logged in: chapters that need a login show their pictures only with it
        const script = this._scripts(dom).find((text) => text.includes('user_hash'));
        const hash = script && script.match(USER_HASH);
        if (hash) {
            this.userHash = hash[1];
        }
        // the chapters that come out later (a date marked as info) cannot be read yet
        const rows = [...dom.querySelectorAll('tr.item-row')].filter(
            (row) => row.querySelector('td > a') && row.querySelector('td.date:not(.text-info)'),
        );
        return rows.map((row) => {
            const link = row.querySelector('a.chapter-link');
            return {
                id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                title: this._chapterTitle(link, manga.title),
            };
        });
    }

    _chapterTitle(link, mangaTitle) {
        // only the text of the link itself: the marks in it (new, paid, ...) are elements
        let title = [...link.childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (title.startsWith(mangaTitle)) {
            title = title.slice(mangaTitle.length).trim();
        }
        // a long title of the manga is cut with an ellipsis before the number of the chapter
        const dots = title.indexOf('…');
        const digit = title.search(/\d/);
        if (dots >= 0 && dots < digit) {
            title = title.slice(dots + 1).trim();
        }
        return title;
    }

    _isBlockedForAnonymous(dom) {
        const settings = this._scripts(dom).find((text) => text.includes('viewSettings'));
        const blocked = settings && settings.match(/\{[^{}]*?['"]blockedForAnonymous['"][^{}]*?\}/);
        return (
            !!blocked &&
            /enabled:\s*true/.test(blocked[0]) &&
            !this._scripts(dom).some((text) => text.includes('window.current_user_id'))
        );
    }

    _scripts(dom) {
        return [...dom.querySelectorAll('script')].map((script) => script.textContent);
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        uri.searchParams.set('mtr', 'true');
        if (this.userHash && !uri.searchParams.has('d')) {
            uri.searchParams.set('d', this.userHash);
        }
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        if (dom.querySelector('div.alert') || dom.querySelector('form.purchase-form')) {
            throw new Error('This chapter is paid: buy it on the website to read it.');
        }
        if (
            [...dom.querySelectorAll('h1')].some((h1) =>
                h1.textContent.includes('требуется премиум'),
            )
        ) {
            throw new Error('This chapter needs a premium subscription of the website.');
        }
        const script = this._scripts(dom).find((text) => text.includes('chapterInfo')) || '';
        const mark = ['rm_h.readerInit(', 'rm_h.readerDoInit('].find((name) =>
            script.includes(name),
        );
        if (!mark) {
            throw new Error(
                'No pictures found: the chapter may need a login to the website, or its reader changed.',
            );
        }
        const begin = script.indexOf(mark);
        const reader = script.slice(begin, script.indexOf(');', begin));
        return [...reader.matchAll(READER_PICTURES)].map(([, host, middle, end]) => {
            let picture;
            if (!middle && end.startsWith('/static/')) {
                picture = this.url + end;
            } else if (middle.endsWith('/manga/')) {
                picture = host + end;
            } else {
                picture = middle + host + end;
            }
            if (!picture.includes('://')) {
                picture = 'https:' + picture;
            }
            // this server needs no token
            if (picture.includes('one-way.work')) {
                picture = picture.split('?')[0];
            }
            return this.createConnectorURI({
                picture: picture.replace('//resh', '//h'),
                referer: uri.href,
            });
        });
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload.picture, this.requestOptions);
        request.headers.set('x-referer', payload.referer);
        const response = await fetch(request);
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }
}

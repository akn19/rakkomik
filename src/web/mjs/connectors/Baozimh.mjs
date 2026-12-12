import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

// the domains of the website and of its mirrors (Keiyoushi)
const DOMAINS =
    /^https?:\/\/(?:[\w-]+\.)?(?:baozimh\.com|webmota\.com|kukuc\.co|twmanga\.com|dinnerku\.com)$/;

// the app version of the website, whose reader still shows the images of a chapter
const APP = 'https://appcn.baozimh.com';

// Waits in a window of the website until the page of its check ("gatekeeper") is done and has led away from itself.
const CHECK_DONE_SCRIPT = `
    new Promise((resolve) => {
        const started = Date.now();
        const look = () => {
            if (!/gatekeeper|challenge/i.test(location.pathname + document.title) || Date.now() - started > 45000) {
                resolve(true);
            } else {
                setTimeout(look, 500);
            }
        };
        look();
    })
`;

/*
 * Baozimh, as the Baozi Manhua extension of Keiyoushi reads it (src/zh/baozimanhua): the list from the pages of
 * /classify, the chapters from the page of the manga, and the images from the reader of the app version of the website,
 * since the website shows a wall with placeholder images instead of the chapter now. The website and its mirrors check
 * browsers with a proof of work ("gatekeeper"): the page of the check does it in a window of the website, and its cookie
 * lets the requests through afterwards.
 */
export default class Baozimh extends Connector {
    constructor() {
        super();
        super.id = 'baozimh';
        super.label = '包子漫書 (baozimh)';
        this.tags = ['manga', 'webtoon', 'chinese'];
        this.url = 'https://cn.baozimh.com';
    }

    canHandleURI(uri) {
        return DOMAINS.test(uri.origin);
    }

    /**
     * Let the page of the check of the website do its work in a window: it sets the cookie that lets the requests through.
     */
    async _passGatekeeper(challenge) {
        try {
            await Engine.Request.fetchUI(
                new Request(challenge, this.requestOptions),
                CHECK_DONE_SCRIPT,
                60000,
            );
        } catch (error) {
            // the page leads away from itself when it is done, which may take the window from the script
            if (
                !/WebFrame was removed|frame was destroyed/i.test(
                    String(error && (error.message || error)),
                )
            ) {
                throw error;
            }
        }
    }

    // a request that passes the check of the website when it is asked for (Keiyoushi: GatekeeperInterceptor)
    async _fetch(url, request = new Request(url, this.requestOptions)) {
        const response = await fetch(request.clone());
        if (response.status !== 403) {
            return response;
        }
        let challenge;
        if (response.headers.get('x-gatekeeper-challenge') === 'required') {
            // the answer is the page of the check itself: the address that was asked shows it
            challenge = request.url;
        } else {
            const answer = await response
                .clone()
                .json()
                .catch(() => ({}));
            if (answer.error !== 'challenge_required' || !answer.challenge_url) {
                return response;
            }
            challenge = new URL(answer.challenge_url, request.url).href;
        }
        await this._passGatekeeper(challenge);
        return fetch(request);
    }

    async _fetchDOM(url) {
        const response = await this._fetch(url);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        return this.createDOM(await response.text());
    }

    // `/comic/<id>` or `/comic/chapter/<id>/<chapter>.html`: the manga (Keiyoushi)
    async _getMangaFromURI(uri) {
        const match = uri.pathname.match(/\/comic\/(?:chapter\/)?([^/]+)/);
        const id = match ? '/comic/' + match[1] : uri.pathname;
        const dom = await this._fetchDOM(new URL(id, this.url));
        return new Manga(this, id, dom.querySelector('.comics-detail__title').textContent.trim());
    }

    async _getMangas() {
        const mangaList = [];
        const seen = new Set();
        // a full page holds 36 mangas, a few pages at a time until the first one that is not full
        for (let first = 1, run = true; run; first += 4) {
            const pages = await inParallel(
                pagesFrom(first, first + 3),
                (page) => this._getMangasFromPage(page),
                {
                    concurrency: 4,
                    perSecond: 2,
                    wait: (ms) => this.wait(ms),
                },
            );
            for (const mangas of pages) {
                mangaList.push(
                    ...mangas.filter((manga) => !seen.has(manga.id) && seen.add(manga.id)),
                );
                if (mangas.length < 36) {
                    run = false;
                    break;
                }
            }
        }
        return mangaList;
    }

    async _getMangasFromPage(page) {
        const dom = await this._fetchDOM(new URL('/classify?page=' + page, this.url));
        return [...dom.querySelectorAll('div.comics-card')]
            .map((card) => {
                const title = card.querySelector('.comics-card__title');
                const poster = card.querySelector('a.comics-card__poster[href]');
                // a card that the website fills in later is a template ({{ ... }})
                if (
                    !title ||
                    !poster ||
                    /{{/.test(title.textContent) ||
                    !title.textContent.trim()
                ) {
                    return undefined;
                }
                return {
                    id: new URL(poster.getAttribute('href'), this.url).pathname,
                    title: title.textContent.trim(),
                };
            })
            .filter(Boolean);
    }

    async _getChapters(manga) {
        const dom = await this._fetchDOM(new URL(manga.id, this.url));
        // a manga without the full list has only the block of the latest chapters (Keiyoushi)
        const all = [
            ...dom.querySelectorAll(
                '#chapter-items .comics-chapters, #chapters_other_list .comics-chapters',
            ),
        ].reverse();
        const chapters = all.length ? all : [...dom.querySelectorAll('.comics-chapters')];
        return chapters
            .map((chapter) => chapter.querySelector('a[href]'))
            .filter(Boolean)
            .map((element) => {
                return {
                    id: this.getRootRelativeOrAbsoluteLink(element, this.url),
                    title: element.textContent.trim(),
                };
            });
    }

    // `?comic_id=<id>&section_slot=<s>&chapter_slot=<c>` or `/comic/chapter/<id>/<s>_<c>.html`: the app reader
    _appChapterURL(chapter) {
        const uri = new URL(chapter, this.url);
        const comic = uri.searchParams.get('comic_id');
        const [id, slot] = comic
            ? [
                  comic,
                  `${uri.searchParams.get('section_slot')}_${uri.searchParams.get('chapter_slot')}.html`,
              ]
            : uri.pathname.split('/chapter/').pop().split('/');
        return `${APP}/baozimhapp/comic/chapter/${id}/${slot}`;
    }

    async _getPages(chapter) {
        const dom = await this._fetchDOM(this._appChapterURL(chapter.id));
        const pages = [...dom.querySelectorAll('.comic-contain source[data-src]')].map(
            (image) => image.dataset.src,
        );
        return [...new Set(pages)].map((page) => this.createConnectorURI(page));
    }

    async _handleConnectorURI(payload) {
        // the CDN sends to regional nodes that are not always reachable, the website serves the images itself; for new
        // chapters only the CDN has them (Keiyoushi)
        const image = new URL(payload);
        image.hostname = image.hostname.replace(/\.baozicdn\.com$/, '.baozimh.com');
        const request = (url) => {
            const request = new Request(url, this.requestOptions);
            request.headers.set('x-referer', this.url + '/');
            return request;
        };
        let response = await this._fetch(image.href, request(image.href));
        if (response.status === 404 && image.pathname.startsWith('/scomic/')) {
            image.hostname = image.hostname.replace(/\.baozimh\.com$/, '.baozicdn.com');
            response = await this._fetch(image.href, request(image.href));
        }
        let data = await response.blob();
        data = await this._blobToBuffer(data);
        this._applyRealMime(data);
        return data;
    }
}

import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// the statuses of the comics page, which lists one status at a time (Ongoing first)
const STATUSES = ['Ongoing', 'Hiatus', 'Completed', 'Canceled', 'Dropped'];

/**
 * The website is rendered by React behind the checks of Cloudflare and of its own, and its former API is gone: the comics,
 * the chapters and the pages are read from its pages in a window, as the extension of Keiyoushi reads them in a WebView.
 */
export default class TempleScan extends Connector {
    constructor() {
        super();
        super.id = 'templescan';
        super.label = 'Temple Scan';
        this.tags = ['webtoon', 'scanlation', 'english'];
        this.url = 'https://templetoons.com';
    }

    canHandleURI(uri) {
        return (
            /^(www\.)?templetoons\.com$/.test(uri.hostname) &&
            /^\/comic\/[^/]+\/?$/.test(uri.pathname)
        );
    }

    async _getMangaFromURI(uri) {
        const id = '/comic/' + uri.pathname.split('/')[2];
        const { title } = await this._getSeries(id);
        return new Manga(this, id, title);
    }

    async _getMangas() {
        const script = `
            new Promise((resolve, reject) => {
                const statuses = ${JSON.stringify(STATUSES)};
                const state = { index: 0, cards: new Map(), waitUntil: 0, loading: false };
                const button = (label) => [...document.querySelectorAll('button')].find((b) => label.test(b.textContent.trim()));
                const timer = setInterval(() => {
                    try {
                        const selects = [...document.querySelectorAll('select')];
                        // changes made before React has hydrated a select are lost
                        if (!selects.length || !selects.every((s) => Object.keys(s).some((k) => k.startsWith('__reactProps$')))) {
                            return;
                        }
                        if (state.loading || Date.now() < state.waitUntil) {
                            return;
                        }
                        if (state.index >= statuses.length) {
                            clearInterval(timer);
                            return resolve([...state.cards.entries()].map(([id, title]) => ({ id, title })));
                        }
                        const status = statuses[state.index];
                        const select = selects.find((s) => [...s.options].some((o) => o.value === status));
                        if (!select) {
                            clearInterval(timer);
                            return reject(new Error('The website no longer has the status filter ' + status));
                        }
                        if (select.value !== status) {
                            Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, status);
                            select.dispatchEvent(new Event('change', { bubbles: true }));
                            // the cards of the status replace the ones shown
                            state.waitUntil = Date.now() + 2500;
                            return;
                        }
                        // each click shows 10 more cards: click again as soon as the page has drawn them
                        if (button(/^load more$/i)) {
                            state.loading = true;
                            const loadMore = () => {
                                const next = button(/^load more$/i);
                                if (!next) {
                                    state.loading = false;
                                    state.waitUntil = Date.now() + 1000;
                                    return;
                                }
                                next.click();
                                requestAnimationFrame(loadMore);
                            };
                            loadMore();
                            return;
                        }
                        for (const link of document.querySelectorAll('main a[href^="/comic/"]')) {
                            const heading = link.querySelector('h2');
                            const id = '/comic/' + new URL(link.href).pathname.split('/')[2];
                            if (heading && !state.cards.has(id)) {
                                state.cards.set(id, heading.textContent.trim());
                            }
                        }
                        state.index++;
                    } catch (error) {
                        clearInterval(timer);
                        reject(error);
                    }
                }, 250);
            });
        `;
        const request = new Request(new URL('/comics', this.url), this.requestOptions);
        return Engine.Request.fetchUI(request, script, 300000);
    }

    async _getChapters(manga) {
        const { chapters } = await this._getSeries(manga.id);
        return chapters;
    }

    /**
     * The title and the readable chapters of a series, once the website has rendered its page. Early access chapters (they
     * need a subscription) are left out.
     */
    async _getSeries(id) {
        const script = `
            new Promise((resolve, reject) => {
                const timer = setInterval(() => {
                    try {
                        const title = document.querySelector('#series-title');
                        if (document.readyState !== 'complete' || !title) {
                            return;
                        }
                        clearInterval(timer);
                        const chapters = [...document.querySelectorAll('a[id^="chapter-link-"]')]
                            .filter((row) => ![...row.querySelectorAll('span')].some((span) => span.textContent.trim() === 'Premium'))
                            .map((row) => {
                                // the name of the chapter, then its title if it has one
                                const spans = [...row.querySelectorAll('div:has(> span > time) > span:not(:has(time))')]
                                    .map((span) => span.textContent.trim())
                                    .filter(Boolean);
                                return {
                                    id: new URL(row.href).pathname,
                                    title: spans.slice(0, 2).join(': ') || row.textContent.trim(),
                                };
                            });
                        resolve({ title: title.textContent.trim(), chapters });
                    } catch (error) {
                        clearInterval(timer);
                        reject(error);
                    }
                }, 250);
            });
        `;
        const request = new Request(new URL(id, this.url), this.requestOptions);
        return Engine.Request.fetchUI(request, script, 60000);
    }

    async _getPages(chapter) {
        // The reader mounts its images only around the reading position and unmounts them again: the page is zoomed out
        // and scrolled to the first page still missing, each image is read as it mounts (the images have to load for the
        // reader to mount the next ones).
        const script = `
            new Promise((resolve, reject) => {
                const urls = {};
                const readImage = (image) => {
                    const box = image.closest('[data-index]');
                    if (box && image.src) {
                        urls[box.dataset.index] = image.src;
                    }
                };
                new MutationObserver((records) => {
                    for (const record of records) {
                        for (const node of record.addedNodes) {
                            if (node.nodeType !== Node.ELEMENT_NODE) continue;
                            if (node.tagName === 'IMG') readImage(node);
                            node.querySelectorAll('img').forEach(readImage);
                        }
                        if (record.type === 'attributes') readImage(record.target);
                    }
                }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
                let loadedAt = 0;
                const timer = setInterval(() => {
                    try {
                        if (!document.body) return;
                        if (/This chapter is early access/.test(document.body.innerText)) {
                            clearInterval(timer);
                            return reject(new Error('This chapter is early access and needs a subscription!'));
                        }
                        document.querySelectorAll('[data-index] img').forEach(readImage);
                        // the website asks for an age confirmation on mature series and hides the pages behind it
                        const adult = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Yes, I am an adult');
                        if (adult) adult.click();
                        document.documentElement.style.zoom = '0.01';
                        const boxes = [...document.querySelectorAll('[data-index]')];
                        if (!boxes.length) {
                            // a chapter without pages shows none within a few seconds of loading
                            if (document.readyState !== 'complete') return;
                            loadedAt = loadedAt || Date.now();
                            if (Date.now() - loadedAt > 8000) {
                                clearInterval(timer);
                                resolve([]);
                            }
                            return;
                        }
                        const missing = boxes.find((box) => !urls[box.dataset.index]);
                        if (!missing) {
                            clearInterval(timer);
                            return resolve(boxes.map((box) => urls[box.dataset.index]));
                        }
                        missing.scrollIntoView({ block: 'center' });
                    } catch (error) {
                        clearInterval(timer);
                        reject(error);
                    }
                }, 250);
            });
        `;
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const images = await Engine.Request.fetchUI(request, script, 120000, true);
        return images.map((image) => this.createConnectorURI(image));
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload, this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        const response = await fetch(request);
        const data = await this._blobToBuffer(await response.blob());
        this._applyRealMime(data);
        return data;
    }
}

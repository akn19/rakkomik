import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * MangaHome, as the MangaHome extension of Keiyoushi reads it (src/en/mangahome of keiyoushi/extensions-source,
 * 2026-12): the directory /directory/<page>.htm (A-Z), a manga /manga/<slug>/ with its chapters in ul.detail-chlist,
 * a chapter names its id and the number of its images in a script (chapter_id, imagecount). The image of a page comes
 * from <chapter>/chapterfun.ashx?cid=&page=&key=, a packed script (p,a,c,k,e,d) whose pix and pvalue make the link.
 */

/**
 * The text of a script packed by Dean Edwards' packer: eval(function(p,a,c,k,e,d){...}('payload',radix,count,'words'.split('|'),...)).
 * It is unpacked as text, the script of the website is not run.
 */
export function unpack(script) {
    const match = script.match(
        /}\s*\(\s*'((?:\\.|[^'\\])*)'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'((?:\\.|[^'\\])*)'\.split\('\|'\)/,
    );
    if (!match) {
        return script;
    }
    const payload = match[1].replace(/\\(.)/g, '$1');
    const radix = parseInt(match[2]);
    const words = match[4].split('|');
    const digits = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
    return payload.replace(/\b\w+\b/g, (word) => {
        let index = 0;
        for (const character of word) {
            const digit = digits.indexOf(character);
            if (digit < 0 || digit >= radix) {
                return word;
            }
            index = index * radix + digit;
        }
        return words[index] || word;
    });
}

export default class MangaHome extends Connector {
    constructor() {
        super();
        super.id = 'mangahome';
        super.label = 'MangaHome';
        this.tags = ['manga', 'english'];
        this.url = 'https://www.mangahome.com';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        return /^https?:\/\/(www\.|m\.)?mangahome\.com$/.test(uri.origin);
    }

    // `/manga/<slug>/...`: the manga /manga/<slug>/
    _mangaPath(path) {
        const slug = path.split('/').filter(Boolean)[1];
        if (!slug) {
            throw new Error('The link is no manga of MangaHome (/manga/<name>/)!');
        }
        return '/manga/' + slug + '/';
    }

    async _getMangaFromURI(uri) {
        const id = this._mangaPath(uri.pathname);
        const data = await this.fetchDOM(
            new Request(new URL(id, this.url), this.requestOptions),
            '.manga-detail h1',
        );
        if (!data.length) {
            throw new Error('Series not found!');
        }
        return new Manga(this, id, data[0].textContent.trim());
    }

    async _getMangas() {
        const mangaList = [];
        const seen = new Set();
        for (let page = 1, run = true; run; page++) {
            const uri = new URL(`/directory/${page}.htm?name.az`, this.url);
            const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
            const mangas = [...dom.querySelectorAll('ul.manga-list .post p.title a')].map(
                (link) => {
                    // the text of a link ends with "..." for a long title, then the title attribute has it
                    const text = link.textContent.trim();
                    return {
                        id: this._mangaPath(new URL(link.getAttribute('href'), this.url).pathname),
                        title: text.endsWith('...') ? link.title.trim() || text : text,
                    };
                },
            );
            mangaList.push(...mangas.filter((manga) => !seen.has(manga.id) && seen.add(manga.id)));
            run = mangas.length > 0 && !!dom.querySelector('.page-nav a.next');
        }
        return mangaList;
    }

    async _getChapters(manga) {
        const data = await this.fetchDOM(
            new Request(new URL(manga.id, this.url), this.requestOptions),
            'ul.detail-chlist > li',
        );
        return data
            .filter((element) => element.querySelector('a'))
            .map((element) => {
                const link = element.querySelector('a');
                const number = element.querySelector('span.pc-none');
                const volume = element.querySelector('span.vol');
                const title = [
                    number && number.textContent.trim() !== 'Ch' ? number.textContent.trim() : '',
                    // the text of the volume itself, not of its children
                    volume
                        ? [...volume.childNodes]
                              .filter((node) => node.nodeType === Node.TEXT_NODE)
                              .map((node) => node.textContent)
                              .join('')
                              .trim()
                        : '',
                ]
                    .filter(Boolean)
                    .join(' - ');
                const path = new URL(link.getAttribute('href'), this.url).pathname;
                return {
                    id: path.endsWith('/') ? path : path + '/',
                    title: title || 'Ch 0',
                    language: 'en',
                };
            });
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        const script = [...dom.querySelectorAll('script')]
            .map((element) => element.textContent)
            .find((text) => /var chapter_id\s*=/.test(text));
        if (!script) {
            if (/has been licensed/i.test(dom.textContent)) {
                throw new Error('This chapter has been licensed, it is not available!');
            }
            throw new Error('The chapter names no images!');
        }
        const chapterId = script.match(/var chapter_id\s*=\s*(\d+)/)[1];
        const count = parseInt(script.match(/var imagecount\s*=\s*(\d+)/)[1]);
        return Array.from({ length: count }, (_, index) =>
            this.createConnectorURI({ chapter: uri.href, id: chapterId, page: index + 1 }),
        );
    }

    async _handleConnectorURI(payload) {
        const uri = new URL('chapterfun.ashx', payload.chapter);
        uri.searchParams.set('cid', payload.id);
        uri.searchParams.set('page', payload.page);
        uri.searchParams.set('key', '');
        const request = new Request(uri, this.requestOptions);
        request.headers.set('x-referer', payload.chapter);
        request.headers.set('x-requested-with', 'XMLHttpRequest');
        const response = await fetch(request);
        const script = unpack(await response.text());
        const host = script.match(/var pix="([^"]+)"/);
        const path = script.match(/var pvalue=\["([^"]+)"/);
        if (!host || !path) {
            throw new Error(`The image ${payload.page} of the chapter was not found!`);
        }
        return super._handleConnectorURI(new URL(host[1] + path[1], 'https://' + uri.host).href);
    }
}

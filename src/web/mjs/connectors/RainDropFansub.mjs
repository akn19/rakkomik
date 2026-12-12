import MangaReaderCMS from './templates/MangaReaderCMS.mjs';
import Manga from '../engine/Manga.mjs';

// the bot checks of the host (both come as a page with status 200): its "One moment" page, then a reCAPTCHA of LiteSpeed
const BOT_CHECK_MARKERS = ['/.lsrecap/recaptcha', '<title>One moment, please...</title>'];

// The website moved to the MangaThemesia theme (read as the extension of Keiyoushi reads it)
export default class RainDropFansub extends MangaReaderCMS {
    constructor() {
        super();
        super.id = 'raindropfansub';
        super.label = 'Rain Drop Fansub';
        this.tags = ['manga', 'webtoon', 'turkish'];
        this.url = 'https://www.raindropteamfan.com';

        this.queryMangas = '.utao .uta .imgu a, .listupd .bs .bsx a, .listo .bs .bsx a';
        this.queryChapters =
            'div.bxcl li, div.cl li, #chapterlist li, ul li:has(div.chbox):has(div.eph-num)';
        this.queryPages = 'div#readerarea source';
        this.queryTitleForURI = '.entry-title, .ts-breadcrumb li:last-child span';
        this.language = 'tr';
    }

    canHandleURI(uri) {
        return /^(www\.)?raindropteamfan\.com$/.test(uri.hostname);
    }

    // the content of a page of the website, or an error when the host shows one of its bot checks instead
    async _fetchPage(uri) {
        const response = await fetch(new Request(uri, this.requestOptions));
        const text = await response.text();
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        if (BOT_CHECK_MARKERS.some((marker) => text.slice(0, 4096).includes(marker))) {
            throw new Error(
                `The website shows its verification (a captcha) instead of "${uri}", open the website in a browser and try again later!`,
            );
        }
        return { text, dom: this.createDOM(text) };
    }

    async _getMangaFromURI(uri) {
        const { dom } = await this._fetchPage(uri);
        const title = dom.querySelector(this.queryTitleForURI);
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    async _getMangas() {
        const mangas = [];
        const seen = new Set();
        for (let page = 1, run = true; run; page++) {
            const { dom } = await this._fetchPage(
                new URL(`/manga/?page=${page}&order=title`, this.url),
            );
            const added = [...dom.querySelectorAll(this.queryMangas)]
                .map((anchor) => ({
                    id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                    title: (anchor.title || anchor.textContent).trim(),
                }))
                .filter((manga) => manga.title && !seen.has(manga.id) && seen.add(manga.id));
            mangas.push(...added);
            run =
                added.length > 0 &&
                Boolean(dom.querySelector('div.pagination .next, div.hpage .r'));
        }
        return mangas;
    }

    async _getChapters(manga) {
        const { dom } = await this._fetchPage(new URL(manga.id, this.url));
        const chapters = [...dom.querySelectorAll(this.queryChapters)]
            .map((element) => {
                const anchor = element.querySelector('a');
                if (!anchor) {
                    return undefined;
                }
                const name = [...element.querySelectorAll('.lch a, .chapternum')]
                    .map((part) => part.textContent.trim())
                    .join(' ');
                return {
                    id: this.getRootRelativeOrAbsoluteLink(anchor, this.url),
                    title: name || anchor.textContent.trim(),
                    language: this.language,
                };
            })
            .filter(Boolean);
        // the link to the first chapter is often wrong on the website: the one to the last chapter tells the order
        const last = dom.querySelector('a .epcurlast');
        const lastId = last
            ? this.getRootRelativeOrAbsoluteLink(last.closest('a'), this.url)
            : undefined;
        return chapters.length === 0 || lastId === chapters[0].id ? chapters : chapters.reverse();
    }

    async _getPages(chapter) {
        const uri = new URL(chapter.id, this.url);
        const { text, dom } = await this._fetchPage(uri);
        const images = [...dom.querySelectorAll(this.queryPages)]
            .map((image) =>
                ['data-lazy-src', 'data-src', 'data-cfsrc', 'src']
                    .map((name) => (image.getAttribute(name) || '').trim())
                    .find(Boolean),
            )
            .filter(Boolean);
        if (images.length > 0) {
            return images.map((link) => new URL(link, uri).href);
        }
        // otherwise the reader gets them from its script `ts_reader.run({...})`, which may come Base64 encoded
        const script = dom.querySelector(
            'script[src^="data:text/javascript;base64,dHNfcmVhZGVyLnJ1bih7"]',
        );
        const source = script ? atob(script.getAttribute('src').split('base64,').pop()) : text;
        const list = source.match(/["']?(?:images|imageUrls)["']?\s*[:=]\s*(\[.*?])/);
        try {
            return list ? JSON.parse(list[1]).map((link) => new URL(link, uri).href) : [];
        } catch {
            return [];
        }
    }
}

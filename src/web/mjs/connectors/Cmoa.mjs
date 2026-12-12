import SpeedBinb from './templates/SpeedBinb.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * コミックシーモア (Cmoa): a store whose volumes are read in a SpeedBinb reader (as the extension of Keiyoushi, ja/cmoa).
 * A volume is opened by its content id in the browser viewer, which sends it on to the reader. The catalogue of the store
 * is far too large for a list: its links are pasted.
 */
export default class Cmoa extends SpeedBinb {
    constructor() {
        super();
        super.id = 'cmoa';
        super.label = 'コミックシーモア (Cmoa)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://www.cmoa.jp';
        // the selectors are the ones of the pages for a desktop browser, and adult titles are shown
        this.requestOptions.headers.set(
            'x-user-agent',
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36',
        );
        this.requestOptions.headers.set('x-cookie', 'safesearch=0; R18user=1');
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const dom = await this.fetchDOM(request);
        const idElement = dom.querySelector('#GA_this_page_title_id');
        const titleElement =
            dom.querySelector('#GA_this_page_title_name') ||
            dom.querySelector('section.brCramb a[href^="/title/"]');
        const id = idElement
            ? idElement.textContent.trim()
            : uri.pathname.split('/').filter(Boolean)[1];
        return new Manga(this, `/title/${id}/`, titleElement.textContent.trim());
    }

    async _getMangas() {
        let msg =
            'This website does not provide a manga list, please copy and paste the URL containing the chapters directly from your browser into HakuNeko.';
        throw new Error(msg);
    }

    _chapterListRequest(manga, page) {
        const uri = new URL(manga.id, this.url);
        uri.searchParams.set('page', page);
        uri.searchParams.set('order', 'down');
        return new Request(uri, this.requestOptions);
    }

    async _getChapters(manga) {
        const first = await this.fetchDOM(this._chapterListRequest(manga, 1));
        const breadcrumb = first.querySelector('section.brCramb a[href^="/title/"]');
        const seriesTitle = (breadcrumb ? breadcrumb.textContent : manga.title)
            .replace(/　/g, ' ')
            .trim();
        const lastPage = Math.max(
            1,
            ...[...first.querySelectorAll('div.pagination li a')]
                .map((element) => parseInt(element.textContent.trim()))
                .filter((page) => !isNaN(page)),
        );
        const others = await inParallel(
            pagesFrom(2, lastPage),
            (page) => this.fetchDOM(this._chapterListRequest(manga, page)),
            { concurrency: 3, wait: this.wait.bind(this) },
        );
        return [first, ...others].flatMap((dom) =>
            [...dom.querySelectorAll('ul.title_vol_vox_vols li')]
                .map((element) => this._chapterOf(element, seriesTitle))
                .filter(Boolean),
        );
    }

    _chapterOf(element, seriesTitle) {
        // the content id of a volume is the name of its cover
        const cover = element.querySelector('div.thum_box source');
        const link = element.querySelector('h3.title_details_title_name_h2 a');
        if (!cover || !link) {
            return null;
        }
        const contentId = cover.getAttribute('src').split('/').pop().split('.')[0];
        const volumeTitle = [...link.childNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent)
            .join('')
            .replace(/　/g, ' ')
            .trim();
        const name =
            volumeTitle.replace(seriesTitle, '').replace(/^[\s:：]+|[\s:：]+$/g, '') || volumeTitle;
        const isFree = !!element.querySelector(
            'div.GA_free.free, div.title_vol_btn_box_w a[href*="browserviewer"]',
        );
        const hasPreview = !!element.querySelector('div.GA_free');
        let prefix = '';
        if (!isFree) {
            prefix = hasPreview ? '🔒 (Preview) ' : '🔒 ';
        }
        return {
            id: `/reader/browserviewer/content_id/${contentId}/`,
            title: prefix + name,
        };
    }

    async _getPages(chapter) {
        // the browser viewer sends a volume on to the reader; the chapters of earlier versions are readers already
        const { dom, location } = await this._fetchReader(new URL(chapter.id, this.url));
        if (location.pathname.includes('/bib/reader')) {
            throw new Error('Novels are not supported!');
        }
        const pages = await this._getPagesFromReaderDocument(dom, location);
        if (pages.length === 0) {
            throw new Error(
                `"${chapter.title}" is not free on ${this.label}: it needs a login and a purchase.`,
            );
        }
        return pages;
    }
}

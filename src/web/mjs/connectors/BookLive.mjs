import SpeedBinb from './templates/SpeedBinb.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * BookLive: a store whose volumes are read in a SpeedBinb reader (as the extension of Keiyoushi, ja/booklive). The pages
 * come straight from the API of the reader with the content id (<title id>_<volume>), without the reader page. The
 * catalogue of the store is far too large for a list: its links are pasted.
 */
export default class BookLive extends SpeedBinb {
    constructor() {
        super();
        super.id = 'booklive';
        super.label = 'BookLive';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://booklive.jp';
        // the pages of the store are the ones of a desktop browser, and adult titles are shown without the check of the age
        this.requestOptions.headers.set(
            'x-user-agent',
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36',
        );
        this.requestOptions.headers.set('x-cookie', 'SAFE_SEARCH_LEVEL=3; IS_AGE_CHECKED=1');
    }

    canHandleURI(uri) {
        // ブッコミ (sp.handycomic.jp) is a BookLive store with the same title ids and links
        return uri.origin === this.url || uri.hostname === 'sp.handycomic.jp';
    }

    async _getMangaFromURI(uri) {
        const segments = uri.pathname.split('/').filter(Boolean);
        let id = uri.pathname;
        if (segments[0] === 'bviewer') {
            // a reader link names the volume as cid=<title id>_<volume>
            const titleId = (uri.searchParams.get('cid') || '').split('_')[0];
            id = `/product/index/title_id/${titleId}`;
        } else if (uri.hostname !== new URL(this.url).hostname && segments.includes('title_id')) {
            id = `/product/index/title_id/${segments[segments.indexOf('title_id') + 1]}`;
        }
        const request = new Request(new URL(id, this.url), this.requestOptions);
        const data = await this.fetchDOM(
            request,
            '#breadcrumb .book_title, div#product_detail_area div.product_info > h1#product_display_1',
            3,
        );
        return new Manga(this, id, data[0].textContent.trim());
    }

    async _getMangas() {
        // https://booklive.jp/select/title/page_no/5012
        const msg =
            'This website does not support mangas/chapters, please copy and paste the links containing the chapters directly from your browser into HakuNeko.';
        throw new Error(msg);
    }

    _segmentsOf(href) {
        return new URL(href, this.url).pathname.split('/').filter(Boolean);
    }

    async _getChapters(manga) {
        const uri = new URL(manga.id, this.url);
        const dom = await this.fetchDOM(new Request(uri, this.requestOptions));
        const breadcrumb = dom.querySelector('#breadcrumb .book_title');
        const mangaTitle = breadcrumb ? breadcrumb.textContent.trim() : manga.title;
        const genres = [...dom.querySelectorAll('#product_field a[href*="/g_ids/"]')];
        const isNovel =
            dom.querySelector(
                '#product_detail_area .category-label--l, #product_detail_area .category-label--b',
            ) !== null || genres.some((element) => element.textContent.includes('小説'));
        if (isNovel) {
            throw new Error('Novels are not supported!');
        }
        let volumes = [...dom.querySelectorAll('div.series_list_area li.item')];
        if (volumes.length === 0) {
            volumes = [...dom.querySelectorAll('#product_detail_area')];
        }
        const chapters = [];
        for (const volume of volumes) {
            // not released yet
            if (volume.querySelector('a.reservation_action')) {
                continue;
            }
            const isLocked =
                !volume.querySelector('a.bl-free_reading') && !!volume.querySelector('a.bl-cart');
            const viewer = volume.querySelector('a.bl-bviewer');
            const freeLink = volume.querySelector('a.bl-free_reading[href*="/title_id/"]');
            const link = volume.querySelector('h3 a');
            const heading = link || volume.querySelector('h1');
            if (!heading) {
                continue;
            }
            const volumeTitle = heading.textContent.trim();
            const segments = this._segmentsOf(link ? link.getAttribute('href') : uri.href);
            let cid;
            if (viewer) {
                cid = `${viewer.dataset.title}_${viewer.dataset.vol}`;
            } else if (freeLink) {
                const free = this._segmentsOf(freeLink.getAttribute('href'));
                cid = `${free[3]}_${free[5]}`;
            } else if (segments[5]) {
                cid = `${segments[3]}_${segments[5]}`;
            } else {
                continue;
            }
            let prefix = '';
            if (isLocked) {
                // a locked volume with a reader has a preview
                prefix = viewer ? '🔒 (Preview) ' : '🔒 ';
            }
            const name = volumeTitle.replace(mangaTitle, '').trim() || volumeTitle;
            chapters.push({
                id: '/bviewer/s/?cid=' + cid,
                title: prefix + name,
                number: parseFloat(cid.split('_').pop()) || 0,
            });
        }
        return chapters
            .sort((self, other) => other.number - self.number)
            .map(({ id, title }) => ({ id, title, language: '' }));
    }

    async _getPages(chapter) {
        const cid = new URL(chapter.id, this.url).searchParams.get('cid');
        const pages = await this._getPagesFromContentInfo(
            new URL('/bib-api/bibGetCntntInfo', this.url),
            cid,
        );
        if (pages.length === 0) {
            throw new Error(
                `"${chapter.title}" is not free on ${this.label}: it needs a login and a purchase.`,
            );
        }
        return pages;
    }
}

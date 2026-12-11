import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { inParallel, pagesFrom } from '../engine/Parallel.mjs';

/*
 * ManhwaIndo (www.manhwaindo.my), as the manhwaindo multisrc of Keiyoushi reads it (lib-multisrc/manhwaindo of
 * keiyoushi/extensions-source, 2026-12): the series from the pages of /series (12 a page; the website has no list on one
 * page and no REST list), the chapters from the script of the page of a series (agcInitialChapters, and the API
 * /wp-json/agc/v1/chapters when the page holds only the first of them), the pages from the images of .reader-area.
 * The images of a page are `source` elements for a connector (see Connector.createDOM).
 */

const INITIAL_CHAPTERS = /agcInitialChapters\s*=\s*(\[[\s\S]*?\]);/;
const TOTAL = /total:\s*(\d+)/;
const SERIES_ID = /seriesId:\s*(\d+)/;

/**
 * The chapters that the page of a series names in its script, how many there are, and the id of the series.
 */
export function chapterConfigOf(html) {
    const initial = html.match(INITIAL_CHAPTERS);
    const total = html.match(TOTAL);
    const series = html.match(SERIES_ID);
    if (!initial) {
        throw new Error('The page of the series holds no chapters!');
    }
    return {
        chapters: JSON.parse(initial[1]),
        total: total ? parseInt(total[1], 10) : 0,
        series: series ? series[1] : undefined,
    };
}

export default class ManhwaIndo extends Connector {
    constructor() {
        super();
        super.id = 'manhwaindo';
        super.label = 'ManhwaIndo';
        this.tags = ['webtoon', 'indonesian'];
        this.url = 'https://www.manhwaindo.my';
        this.requestOptions.headers.set('x-referer', this.url + '/');
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:www\.)?manhwaindo\.(?:my|io|com|id)$/.test(uri.origin);
    }

    async _getMangaFromURI(uri) {
        const request = new Request(new URL(uri.pathname, this.url), this.requestOptions);
        const [title] = await this.fetchDOM(request, 'h1.bm-series__title');
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    async _getListPage(number) {
        const uri = new URL(number > 1 ? `/series/page/${number}/` : '/series/', this.url);
        uri.searchParams.set('sort', 'title');
        const [body] = await this.fetchDOM(new Request(uri, this.requestOptions), 'body');
        const mangas = body
            ? [...body.querySelectorAll('a.bm-card')]
                  .map((card) => {
                      const title = card.querySelector('.bm-card__title');
                      return title
                          ? {
                                id: this.getRootRelativeOrAbsoluteLink(card, this.url),
                                title: title.textContent.trim(),
                            }
                          : null;
                  })
                  .filter(Boolean)
            : [];
        const last = body
            ? Math.max(
                  0,
                  ...[...body.querySelectorAll('a[href*="/series/page/"]')]
                      .map((link) =>
                          parseInt(
                              (link.getAttribute('href').match(/\/series\/page\/(\d+)\//) || [])[1],
                              10,
                          ),
                      )
                      .filter(Number.isFinite),
              )
            : 0;
        return { mangas, last };
    }

    async _getMangas() {
        const first = await this._getListPage(1);
        // Keiyoushi asks the website 4 times a second
        const rest = await inParallel(
            pagesFrom(2, first.last),
            (number) => this._getListPage(number),
            {
                concurrency: 4,
                perSecond: 4,
            },
        );
        const seen = new Set();
        return [first, ...rest]
            .flatMap((page) => page.mangas)
            .filter((manga) => !seen.has(manga.id) && seen.add(manga.id));
    }

    async _getChapters(manga) {
        const page = new URL(manga.id, this.url);
        const response = await fetch(new Request(page, this.requestOptions));
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${page.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        let { chapters, total, series } = chapterConfigOf(await response.text());
        if (series && chapters.length < total) {
            const uri = new URL('/wp-json/agc/v1/chapters', this.url);
            uri.searchParams.set('series', series);
            const request = new Request(uri, this.requestOptions);
            request.headers.set('x-referer', page.href);
            chapters = await this.fetchJSON(request, 2);
        }
        return chapters.map((chapter) => ({
            id: this.getRootRelativeOrAbsoluteLink(chapter.url, this.url),
            title: `Chapter ${chapter.chapter}`,
        }));
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const images = await this.fetchDOM(request, '.reader-area source');
        const links = images
            .map((image) => image.getAttribute('src'))
            .filter(Boolean)
            // the image hosts link http, which only leads to https
            .map((link) => this.getAbsolutePath(link, request.url).replace(/^http:/, 'https:'));
        return [...new Set(links)];
    }
}

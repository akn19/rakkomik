import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

// the permalink of a chapter of a series: the permalink of the series, then the chapter or volume
const CHAPTER_SLUG = /^(.*?)_(ch[0-9_]+|volume_[0-9_\w]+)$/;

/**
 * @author Neogeek
 */
export default class DynastyScans extends Connector {
    constructor() {
        super();
        // Public members for usage in UI (mandatory)
        super.id = 'dynasty-scans';
        super.label = 'DynastyScans';
        this.tags = ['manga', 'english'];
        // Private members for internal usage only (convenience)
        this.url = 'https://dynasty-scans.com';
        // the earliest moment for the next request (see _fetchJSONPaced)
        this.nextRequest = 0;
    }

    /**
     * The JSON of a page of the website (its address with `.json`). The website answers 503 to more than a request a
     * second, so the requests are paced at one a second (as the extension of Keiyoushi does), and a 503 is asked again.
     */
    async _fetchJSONPaced(path) {
        const now = Date.now();
        const start = Math.max(now, this.nextRequest);
        this.nextRequest = start + 1000;
        if (start > now) {
            await this.wait(start - now);
        }
        const request = new Request(new URL(path, this.url), this.requestOptions);
        request.headers.set('accept', 'application/json, text/javascript, */*; q=0.01');
        return this.fetchJSON(request, 3);
    }

    async _getMangaFromURI(uri) {
        const [directory, permalink] = uri.pathname.split('/').filter(Boolean);
        // a chapter of a series leads to its series, when the series is there
        const series = directory === 'chapters' && permalink.match(CHAPTER_SLUG);
        if (series) {
            try {
                const data = await this._fetchJSONPaced(`/series/${series[1]}.json`);
                return new Manga(this, `/series/${data.permalink}`, data.name.trim());
            } catch {
                // the chapter belongs to no series of that name (an anthology, a doujin): the chapter stands alone
            }
        }
        const data = await this._fetchJSONPaced(`/${directory}/${permalink}.json`);
        return new Manga(this, `/${directory}/${permalink}`, (data.name || data.title).trim());
    }

    async _getMangas() {
        let mangaList = [];
        const mangaTypes = ['series', 'anthologies', 'issues', 'doujins'];
        for (let type of mangaTypes) {
            const mangas = await this._getMangasFromPages(type);
            mangaList.push(...mangas);
        }
        return mangaList;
    }

    async _getMangasFromPages(type) {
        let mangaListFromPages = [];
        for (let page = 1, run = true; run; page++) {
            const json = await this._fetchJSONPaced(`/${type}.json?page=${page}`);
            // the entries are grouped by their first letter: [ { "A": [ ... ] }, { "B": [ ... ] } ]
            for (const group of json.tags) {
                for (const letter in group) {
                    mangaListFromPages.push(
                        ...group[letter].map((manga) => ({
                            id: `${type}/${manga.permalink}`,
                            title: manga.name.trim(),
                        })),
                    );
                }
            }
            run = page < json.total_pages;
        }
        return mangaListFromPages;
    }

    async _getChapters(manga) {
        const data = await this._fetchJSONPaced(`${manga.id}.json`);
        // a single chapter that stands alone
        if (data.pages) {
            return [{ id: `/chapters/${data.permalink}`, title: data.title.trim(), language: '' }];
        }
        // the chapters of a long series come in pages
        let taggings = [...data.taggings];
        for (let page = 2; page <= (data.total_pages || 1); page++) {
            const next = await this._fetchJSONPaced(`${manga.id}.json?page=${page}`);
            taggings.push(...next.taggings);
        }
        // a header (a volume, a part) names the chapters that follow it
        let header = undefined;
        let chapterList = [];
        for (const item of taggings) {
            if ('header' in item) {
                header = item.header || undefined;
                continue;
            }
            let title = (header ? `${header} ${item.title}` : item.title).trim();
            const authors = (item.tags || []).filter((tag) => tag.type === 'Author');
            if (data.type !== 'Series' && authors.length) {
                title += ' by ' + authors.map((tag) => tag.name).join(' and ');
            }
            chapterList.push({ id: `/chapters/${item.permalink}`, title, language: '' });
        }
        // rename duplicate chapters, using a stack to count preceding chapters with the same name
        let titleStack = [];
        for (let chapter of chapterList) {
            // do not change the command order!
            let duplicateCount = titleStack.filter((t) => t === chapter.title).length;
            titleStack.push(chapter.title);
            chapter.title += duplicateCount > 0 ? ` #${duplicateCount}` : '';
        }
        // the website lists the oldest chapter first (a doujin collects separate stories in its own order)
        return data.type !== 'Doujin' ? chapterList.reverse() : chapterList;
    }

    async _getPages(chapter) {
        const json = await this._fetchJSONPaced(`${chapter.id}.json`);
        return json.pages.map((page) => new URL(page.url, this.url).href);
    }
}

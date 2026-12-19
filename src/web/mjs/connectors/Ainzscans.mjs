import LoneSeal from './templates/LoneSeal.mjs';
import Manga from '../engine/Manga.mjs';

// the pages of advertisement that the website adds to a chapter (keiyoushi, id/ainzscansid)
const AD_PAGE = /^(?:99[5-9](?:-\d+)?\.\w+|00\.[01]\.jpg)$/;

/*
 * Ainz Scans: an API of the LoneSeal family (see templates/LoneSeal.mjs), whose pages can be scrambled as the ones of Soul
 * Scans, and whose chapters hold pages of advertisement. The API is at api.<domain> of the website (v1.ainzscans.uk:
 * api.ainzscans.uk), so it follows the website when the hub moves it.
 */

// the address of the API of a domain of the website
export function apiOf(url) {
    const uri = new URL(url);
    uri.hostname = uri.hostname.replace(/^[^.]+\./, 'api.');
    return uri.origin + '/api/';
}
export default class Ainzscans extends LoneSeal {
    constructor() {
        super();
        super.id = 'ainzscans';
        super.label = 'Ainz Scans';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = {
            url: 'https://www.ainzscans.net/',
            domains: /^https:\/\/v\d+\.ainzscans\d*\.[a-z]+$/,
        };
        this.tags = ['manhwa', 'manhua', 'indonesian', 'scanlation'];
        // v3.ainzscans01.com (and its API) is gone since 2026-12
        this.url = 'https://v1.ainzscans.uk';
        this.api = apiOf(this.url);
    }

    canHandleURI(uri) {
        // the links of the former domains as well
        return /^https?:\/\/(?:v\d+\.)?ainzscans\d*\.[a-z]+$/.test(uri.origin);
    }

    async _initializeConnector() {
        const uri = new URL(this.url);
        const request = new Request(uri.href, this.requestOptions);
        this.url = await Engine.Request.fetchUI(request, 'window.location.origin');
        this.api = apiOf(this.url);
        console.log(`Assigned URL '${this.url}' to ${this.label}`);
    }

    _cleanTitle(title, mangaTitle) {
        title = title || '';
        mangaTitle = mangaTitle || '';
        const cleaned = title
            .replace(mangaTitle, '')
            .replace(/\s+Bahasa\s+Indonesia\s*$/i, '')
            .trim();
        return (cleaned || title).trim();
    }

    async _getMangaFromURI(uri) {
        const segments = uri.pathname.split('/').filter((segment) => segment.length > 0);
        const slug = segments[segments.indexOf('comic') + 1] || segments[segments.length - 1];
        try {
            const request = new Request(
                new URL('./series/comic/' + slug, this.api),
                this.requestOptions,
            );
            const data = await this.fetchJSON(request);
            return new Manga(this, data.slug, this._cleanTitle(data.title));
        } catch (error) {
            const request = new Request(new URL('/comic/' + slug, this.url), this.requestOptions);
            const data = await this.fetchDOM(request, 'section h1.text-white');
            return new Manga(this, slug, this._cleanTitle(data[0].textContent));
        }
    }

    // the order of the search that the website uses
    get _searchOrder() {
        return { sort: 'latest', order: 'desc' };
    }

    _titleOf(entry) {
        return this._cleanTitle(entry.title);
    }

    async _getChapters(manga) {
        const request = new Request(
            new URL('./series/comic/' + manga.id, this.api),
            this.requestOptions,
        );
        const data = await this.fetchJSON(request);
        return (data.units || [])
            .sort((self, other) => parseFloat(other.sort_number) - parseFloat(self.sort_number))
            .map((unit) => {
                return {
                    id: unit.slug,
                    title: unit.number
                        ? 'Chapter ' + parseFloat(unit.number)
                        : unit.title || unit.slug,
                };
            });
    }

    _isAdPage(url) {
        return AD_PAGE.test(new URL(url).pathname.split('/').pop());
    }
}

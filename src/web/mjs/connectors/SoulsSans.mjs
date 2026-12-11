import LoneSeal from './templates/LoneSeal.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Soul Scans: an API of the LoneSeal family (the extension of Keiyoushi, lib-multisrc/loneseal) on the domain of the site,
 * which changes now and then, so the domain is a setting. Pages on Blogger are asked for in their full size, and the pages
 * that the site scrambles (cut into tiles that are put in another order) are put together again.
 */

export { parseScrambleKey, unscramble, fullResolution } from './templates/LoneSeal.mjs';

export default class SoulsSans extends LoneSeal {
    constructor() {
        super();
        super.id = 'soulscans';
        super.label = 'Soul Scans';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = {
            url: 'https://soulscans.my.id/',
            domains: /^https:\/\/s\d+\.soulscans\.[a-z]+$/,
        };
        this.tags = ['manga', 'manhwa', 'manhua', 'indonesian'];
        this.config = {
            url: {
                label: 'URL',
                description: `This website changes its domain regularly.\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: 'https://s2.soulscans.fit',
            },
        };
    }

    get url() {
        // an origin, without a slash at the end: canHandleURI compares it with the origin of a link
        return this.config.url.value.trim().replace(/\/+$/, '');
    }

    set url(value) {
        if (this.config && value) {
            this.config.url.value = value;
            Engine.Settings.save();
        }
    }

    // the API is on the domain of the site
    get api() {
        return this.url + '/api/';
    }

    canHandleURI(uri) {
        // the links of the earlier domains (soulscans.asia, soulscans.org, ...) as well
        return (
            uri.origin === this.url ||
            /^https?:\/\/([a-z0-9-]+\.)?soulscans\.(fit|asia|org|my\.id)$/.test(uri.origin)
        );
    }

    _apiRequest(path) {
        return new Request(new URL(path, this.api), this.requestOptions);
    }

    async _getMangaFromURI(uri) {
        // the page of a series (/comic/<slug>) or of one of its chapters (/comic/<slug>/chapter/<chapter>)
        const segments = uri.pathname.split('/').filter(Boolean);
        const slug = segments[0] === 'comic' && segments[1] ? segments[1] : segments.pop();
        const data = await this.fetchJSON(this._apiRequest(`series/comic/${slug}`));
        return new Manga(this, data.slug, data.title.trim());
    }

    async _getChapters(manga) {
        const data = await this.fetchJSON(this._apiRequest(`series/comic/${manga.id}`));
        return data.units.map((unit) => {
            const title = unit.number ? `Chapter ${Number(unit.number)}` : unit.title;
            return {
                id: unit.slug,
                title: unit.is_locked ? `🔒 ${title}` : title,
            };
        });
    }
}

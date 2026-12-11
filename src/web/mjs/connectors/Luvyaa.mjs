import WordPressMangastream from './templates/WordPressMangastream.mjs';

// the addresses of the chapters for the members of Premium (Early Access), in a script of the page of a manga
const LOCKED_URLS = /lockedUrls\s*=\s*\[([^\]]*)]/;

/*
 * Luvyaa: a website of the Mangastream family that changes its domain (v5, v6, ... of luvyaa.co), as the extension of
 * Keiyoushi (id/Luvyaa) reads it. luvyaa.co leads to the current domain, which the connector follows when it starts (its hub, see
 * engine/DomainHub.mjs; the domain is a setting as well). The chapters for the members of Premium (Early Access) have no pages for anybody else:
 * they are left out, or shown marked when the setting asks for it.
 */
export default class Luvyaa extends WordPressMangastream {
    constructor() {
        super();
        super.id = 'luvyaa';
        super.label = 'Luvyaa';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = { url: 'https://luvyaa.co/', domains: /^https:\/\/[\w-]+\.luvyaa\.co$/ };
        this.tags = ['manga', 'webtoon', 'indonesian'];
        this.config = {
            url: {
                label: 'URL',
                description: `This website changes its domain regularly (https://luvyaa.co leads to the current one).\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: 'https://v6.luvyaa.co',
            },
            showLocked: {
                label: 'Show locked chapters',
                description:
                    'Show the chapters for the members of Premium (Early Access), marked 🔒.\nThey have no pages without such an account.',
                input: 'checkbox',
                value: false,
            },
        };
        this.path = '/manga/list-mode/';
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

    canHandleURI(uri) {
        // the links of the earlier domains (v5, ... of luvyaa.co) as well
        return uri.origin === this.url || /^https?:\/\/(?:[\w-]+\.)?luvyaa\.co$/.test(uri.origin);
    }

    // the path of an address, without a slash at the end
    _pathOf(url) {
        try {
            return new URL(url, this.url).pathname.replace(/\/+$/, '');
        } catch {
            return null;
        }
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const elements = await this.fetchDOM(request, `${this.queryChapters}, script`);
        const scripts = elements.filter((element) => element.tagName === 'SCRIPT');
        const match = LOCKED_URLS.exec(scripts.map((script) => script.textContent).join('\n'));
        const locked = new Set(
            (match ? match[1].split(',') : [])
                .map((url) =>
                    this._pathOf(
                        url
                            .trim()
                            .replace(/^['"]|['"]$/g, '')
                            .replace(/\\\//g, '/'),
                    ),
                )
                .filter(Boolean),
        );
        return elements
            .filter((element) => element.tagName !== 'SCRIPT')
            .map((element) => {
                this.adLinkDecrypt(element);
                const id = this.getRootRelativeOrAbsoluteLink(element, request.url);
                const title =
                    element
                        .querySelector(this.queryChaptersTitle)
                        .textContent.replace(manga.title, '')
                        .trim() || manga.title;
                return locked.has(this._pathOf(id))
                    ? { id, title: `🔒 ${title}`, locked: true }
                    : { id, title };
            })
            .filter((chapter) => !chapter.locked || this.config.showLocked.value)
            .map(({ id, title }) => ({ id, title }));
    }
}

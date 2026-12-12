import ReadManga from './ReadManga.mjs';

/**
 * A website of GroupLe, read as ReadManga reads them (the "grouple" theme of Keiyoushi).
 */
export default class AllHentai extends ReadManga {
    constructor() {
        super();
        super.id = 'allhentai';
        super.label = 'AllHentai';
        this.tags = ['hentai', 'russian'];
        this.url = 'https://20.allhen.online';
        this.links = {
            login: 'https://20.allhen.online/internal/auth',
        };
        this.config = {
            throttle: {
                label: 'Throttle Requests [ms]',
                description:
                    'Enter the timespan in [ms] to delay consecutive HTTP requests.\nThe website may block you for to many consecuitive requests.',
                input: 'numeric',
                min: 1000,
                max: 7500,
                value: 1500,
            },
        };
    }

    // the website marks the content for readers who are logged in in its view context, and shows the avatar of one
    _isBlockedForAnonymous(dom) {
        const context = this._scripts(dom).find((text) => text.includes('UI.ViewContext'));
        return (
            !!context &&
            context.includes("useContext('blockedForAnonymous") &&
            !dom.querySelector('.user-avatar')
        );
    }
}

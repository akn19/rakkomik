// The hubs of websites that change their domain (engine/DomainHub.mjs): a page that stays names the current domain, by a
// redirect, in its links and text, or in the `host` of a JSON file. A connector follows its hub when it starts, keeps its
// domain while the hub still names it, and moves to the domain that the hub names most when that one answers. The pages
// here are made after the hubs of 2026-12-12 (ikiru.id, mgkomik.my.id, the configuration of shinigami.to, ...).

let domainsOfHub = null;
let followHub = null;
let Connector = null;

beforeAll(async () => {
    ({ domainsOfHub, followHub } = await import('../mjs/engine/DomainHub.mjs'));
    Connector = (await import('../mjs/engine/Connector.mjs')).default;
});

let requests = null;

beforeEach(() => {
    globalThis.Engine = {
        Settings: { save: vi.fn(), addEventListener: vi.fn() },
        Request: { fetchUI: vi.fn(async () => undefined) },
        Storage: { sanatizePath: (path) => path },
    };
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete globalThis.Engine;
});

// an answer that says where it came from (the end of a redirect)
function answer(body, url, status = 200) {
    const response = new Response(body, { status });
    Object.defineProperty(response, 'url', { value: url });
    return response;
}

// the internet: `pages[origin]` answers a request (a string is a page at the address that was asked)
function internet(pages) {
    requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            requests.push(request.url);
            const page = pages[new URL(request.url).origin];
            if (page === undefined) {
                throw new TypeError('Failed to fetch');
            }
            return typeof page === 'function' ? page(request.url) : answer(page, request.url);
        }),
    );
}

const IKIRU = /^https:\/\/v\d+\.ikiru\.[a-z]+$/;
const MGKOMIK = /^https:\/\/(?!komentar\.)[\w-]+\.mgkomik\.cc$/;

describe('the domains that a hub names', () => {
    it('should take the end of the redirect of the hub', async () => {
        internet({ 'https://luvyaa.co': () => answer('', 'https://v7.luvyaa.co/') });
        expect(await domainsOfHub('https://luvyaa.co/', /^https:\/\/[\w-]+\.luvyaa\.co$/)).toEqual([
            'https://v7.luvyaa.co',
        ]);
    });

    it('should take the domains of its page, the most named first, whatever their case, and not the hub itself', async () => {
        internet({
            'https://ikiru.id': `<a href="https://ikiru.id/about">Ikiru</a>
                <a href="https://v1.ikiru.wtf/">old</a>
                <a href="https://V2.ikiru.wtf/">Baca</a> <p>https://v2.ikiru.wtf</p> <a href="https://v2.ikiru.wtf/series">`,
        });
        expect(await domainsOfHub('https://ikiru.id/', IKIRU)).toEqual([
            'https://v2.ikiru.wtf',
            'https://v1.ikiru.wtf',
        ]);
    });

    it('should keep the order of the first mention among domains that are named as often', async () => {
        internet({
            'https://westmanga.site': 'https://v1.westmanga.my then https://v1.westmanga.top',
        });
        expect(
            await domainsOfHub('https://westmanga.site/', /^https:\/\/v\d+\.westmanga\.[a-z]+$/),
        ).toEqual(['https://v1.westmanga.my', 'https://v1.westmanga.top']);
    });

    it('should leave out the hosts that the pattern does not take (the comments of MGKOMIK)', async () => {
        internet({
            'https://mgkomik.my.id':
                'https://komentar.mgkomik.cc https://komentar.mgkomik.cc https://id.mgkomik.cc https://web1.mgkomik.cc',
        });
        expect(await domainsOfHub('https://mgkomik.my.id/', MGKOMIK)).toEqual([
            'https://id.mgkomik.cc',
            'https://web1.mgkomik.cc',
        ]);
    });

    it('should take the host of a JSON file (the configuration of Shinigami)', async () => {
        internet({ 'https://config.shinigami.gg': '{"host":"s2.shinigami.mx","server":1}' });
        expect(
            await domainsOfHub(
                'https://config.shinigami.gg/assets/config/web-host.json',
                /^https:\/\/[\w-]+\.shinigami\.mx$/,
            ),
        ).toEqual(['https://s2.shinigami.mx']);
    });
});

describe('following a hub', () => {
    function connector(url, hub = 'https://ikiru.id/', domains = IKIRU) {
        return { label: 'Site', url, hub: { url: hub, domains } };
    }

    it('should keep the domain of the connector while the hub names it, even when it names another one more', async () => {
        internet({
            'https://mgkomik.my.id':
                'https://id.mgkomik.cc https://id.mgkomik.cc https://web1.mgkomik.cc',
            'https://web1.mgkomik.cc': 'the website',
        });
        const site = connector('https://web1.mgkomik.cc', 'https://mgkomik.my.id/', MGKOMIK);
        expect(await followHub(site)).toBe('https://web1.mgkomik.cc');
        expect(requests).toEqual(['https://mgkomik.my.id/', 'https://web1.mgkomik.cc/']);
    });

    it('should leave a domain that the hub still names but that is gone, for the one that it names most', async () => {
        // Ainz Scans on 2026-12-19: the hub named v3.ainzscans01.com still, whose name no longer resolves
        const AINZ = /^https:\/\/v\d+\.ainzscans\d*\.[a-z]+$/;
        internet({
            'https://www.ainzscans.net':
                'https://v1.ainzscans.uk https://v1.ainzscans.uk https://v3.ainzscans01.com',
            'https://v1.ainzscans.uk': 'the website',
        });
        const site = connector('https://v3.ainzscans01.com', 'https://www.ainzscans.net/', AINZ);
        expect(await followHub(site)).toBe('https://v1.ainzscans.uk');
        expect(requests).toEqual([
            'https://www.ainzscans.net/',
            'https://v3.ainzscans01.com/',
            'https://v1.ainzscans.uk/',
        ]);
    });

    it('should keep a domain that is gone when the hub names no other', async () => {
        internet({ 'https://ikiru.id': 'https://v2.ikiru.wtf' });
        const site = connector('https://v2.ikiru.wtf');
        expect(await followHub(site)).toBe('https://v2.ikiru.wtf');
    });

    it('should move to the domain that the hub names most when its own is not named any more, and it answers', async () => {
        internet({
            'https://ikiru.id': 'https://v3.ikiru.wtf',
            'https://v3.ikiru.wtf': 'the website',
        });
        const site = connector('https://v2.ikiru.wtf');
        expect(await followHub(site)).toBe('https://v3.ikiru.wtf');
        expect(site.url).toBe('https://v3.ikiru.wtf');
        expect(requests).toEqual(['https://ikiru.id/', 'https://v3.ikiru.wtf/']);
    });

    it('should take a check of Cloudflare for an answer of the new domain: the application passes it', async () => {
        internet({
            'https://mgkomik.my.id': 'https://id.mgkomik.cc',
            'https://id.mgkomik.cc': (url) => answer('<title>Just a moment...</title>', url, 403),
        });
        const site = connector('https://web1.mgkomik.cc', 'https://mgkomik.my.id/', MGKOMIK);
        expect(await followHub(site)).toBe('https://id.mgkomik.cc');
    });

    it('should take the end of the redirects of the new domain', async () => {
        internet({
            'https://ikiru.id': 'https://v3.ikiru.wtf',
            'https://v3.ikiru.wtf': () => answer('', 'https://v4.ikiru.wtf/'),
        });
        expect(await followHub(connector('https://v2.ikiru.wtf'))).toBe('https://v4.ikiru.wtf');
    });

    it.each([
        ['the hub cannot be reached', {}],
        ['the hub names no domain', { 'https://ikiru.id': '<p>maintenance</p>' }],
        ['the new domain cannot be reached', { 'https://ikiru.id': 'https://v3.ikiru.wtf' }],
        [
            'the new domain leads to another website',
            {
                'https://ikiru.id': 'https://v3.ikiru.wtf',
                'https://v3.ikiru.wtf': () => answer('', 'https://animeplus.id/'),
            },
        ],
    ])('should keep the domain when %s', async (_, pages) => {
        internet(pages);
        const site = connector('https://v2.ikiru.wtf');
        expect(await followHub(site)).toBe('https://v2.ikiru.wtf');
        expect(site.url).toBe('https://v2.ikiru.wtf');
    });
});

describe('a connector that names its hub', () => {
    // a connector that remembers the domain it started on (the class is made once the engine is loaded)
    function siteWith(hub) {
        class Site extends Connector {
            constructor() {
                super();
                super.id = 'site';
                super.label = 'Site';
                this.url = 'https://v2.ikiru.wtf';
                this.hub = hub;
                this.started = [];
            }

            async _initializeConnector() {
                this.started.push(this.url);
            }
        }
        return new Site();
    }

    it('should follow it once, before its own initialization', async () => {
        internet({
            'https://ikiru.id': 'https://v3.ikiru.wtf',
            'https://v3.ikiru.wtf': 'the website',
        });
        const site = siteWith({ url: 'https://ikiru.id/', domains: IKIRU });
        await Promise.all([site.initialize(), site.initialize()]);
        await site.initialize();
        expect(site.started).toEqual(['https://v3.ikiru.wtf']);
        expect(requests).toEqual(['https://ikiru.id/', 'https://v3.ikiru.wtf/']);
    });

    it('should start as before without a hub', async () => {
        internet({});
        const site = siteWith(undefined);
        await site.initialize();
        expect(site.started).toEqual(['https://v2.ikiru.wtf']);
        expect(requests).toEqual([]);
    });
});

describe('the hubs of the connectors', () => {
    // the hub, the domain of the connector, and its domains of 2026-12-12 that the hub named
    it.each([
        ['Ikiru', 'https://ikiru.id/', ['https://v2.ikiru.wtf']],
        ['Kiryuu', 'https://kiryuu.io/', ['https://v7.kiryuu.to']],
        ['Noromax', 'https://www.noromax.my.id/', ['https://noromax02.my.id']],
        ['Voratoon', 'https://voratoon.id/', ['https://voratoon.co', 'https://13.voratoon.com']],
        [
            'ShinigamiID',
            'https://config.shinigami.gg/assets/config/web-host.json',
            ['https://s1.shinigami.mx'],
        ],
        ['SoulsSans', 'https://soulscans.my.id/', ['https://s2.soulscans.fit']],
        [
            'Ainzscans',
            'https://www.ainzscans.net/',
            ['https://v1.ainzscans.uk', 'https://v3.ainzscans01.com'],
        ],
        [
            'WestManga',
            'https://westmanga.site/',
            ['https://v1.westmanga.my', 'https://v1.westmanga.top'],
        ],
        ['Mgkomik', 'https://mgkomik.my.id/', ['https://one.mgkomik.to', 'https://v1.mgkomik.cc']],
        ['Bacami', 'https://bacami.site/', ['https://v1.bacami.site']],
        [
            'ComixTo',
            'https://mycomix.info/',
            ['https://comix.li', 'https://comix.st', 'https://comix.ws'],
        ],
        ['Luvyaa', 'https://luvyaa.co/', ['https://v6.luvyaa.co']],
    ])('%s should follow %s, and take its domains, not the hub', async (name, hub, domains) => {
        const { default: Class } = await import(`../mjs/connectors/${name}.mjs`);
        const site = new Class();
        expect(site.hub.url).toBe(hub);
        expect(domains).toContain(site.url);
        for (const domain of domains) {
            expect(site.hub.domains.test(domain)).toBe(true);
        }
        expect(site.hub.domains.test(new URL(hub).origin)).toBe(false);
    });

    it('should not take the comments of MGKOMIK for its website', async () => {
        const { default: Mgkomik } = await import('../mjs/connectors/Mgkomik.mjs');
        expect(new Mgkomik().hub.domains.test('https://komentar.mgkomik.cc')).toBe(false);
    });
});

// Lunar (lunarx.cz): the list and the chapters from the API, the images of a chapter read from the state of the reader of
// its page (the script of the extension of Keiyoushi, all/lunaranime lunar-reader.js, run here against a page with a
// tree of React fibers and a timeline of requests of its own), the veils that the page asks for as it goes down the
// chapter, the window that is shown when the check of the site stays, the veils of the pages and the vault, which answers
// 503 while it prepares a file. The shapes are the ones of the extension on 2026-12-04.

let Lunar = null;

beforeAll(async () => {
    Lunar = await import('../mjs/connectors/LunarAnimes.mjs');
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete globalThis.Engine;
});

// ================================ the page of a chapter ================================

/**
 * A page of the site as the reader script sees it: the fibers of React below the body (`props` and the states of the hooks
 * of a component of the reader), the widgets of a check, the height of the chapter, and the requests of the page
 * (`requests`: the ones with `at` come once the page went down that far). `set` changes what the page shows, `scrolls`
 * keeps where the page went.
 */
function createPage(view = {}) {
    const page = { view, top: 0, scrolls: [] };
    page.set = (next) => {
        page.view = next;
    };
    const widget = { getBoundingClientRect: () => ({ height: 65 }), parentElement: null };
    page.document = {
        get body() {
            if (page.view.react === false) {
                return {};
            }
            const reader = {
                memoizedProps: page.view.props || {},
                memoizedState: (page.view.hooks || []).reduceRight(
                    (next, memoizedState) => ({ memoizedState, next }),
                    null,
                ),
            };
            const other = { memoizedProps: { className: 'header' }, memoizedState: null };
            const root = { memoizedProps: {}, memoizedState: null, child: other };
            other.return = root;
            other.sibling = reader;
            reader.return = root;
            return { __reactFiber$x1y2: reader };
        },
        documentElement: {
            style: {},
            get scrollHeight() {
                return page.view.height || 1200;
            },
        },
        querySelectorAll(selector) {
            const shown = page.view.widgets || [];
            return shown.some((name) => selector.includes(name)) ? [widget] : [];
        },
    };
    page.window = {
        innerHeight: 600,
        scrollTo: ({ top }) => {
            page.top = top;
            page.scrolls.push(top);
        },
    };
    page.performance = {
        getEntriesByType: (type) =>
            type === 'resource'
                ? (page.view.requests || [])
                      .filter((request) => (request.at || 0) <= page.top)
                      .map((request) => ({
                          name: request.url,
                          initiatorType: request.type || 'fetch',
                      }))
                : [],
    };
    return page;
}

const CHAPTER = { slug: 'the-cliff', chapter: '1', language: 'de' };

const imagesOf = (urls) => urls.map((url) => ({ url }));

const pageImage = (number) => `https://vault.lunarx.cz/cdn/the-cliff/1/c1_page_${number}_a9.webp`;
const pageVeil = (number) => `https://vault.lunarx.cz/v/the-cliff/1/c1_page_${number}_veil.svg`;

/**
 * The windows of the site: each runs the script of the connector on the next page of `pages`.
 */
function stubEngine(pages) {
    const windows = [...pages];
    const fetchBrowser = vi.fn(async (request, preload, script) => {
        const page = windows.shift();
        if (!page) {
            throw new Error('no window was expected');
        }
        vi.stubGlobal('document', page.document);
        vi.stubGlobal('window', page.window);
        vi.stubGlobal('performance', page.performance);
        return (0, eval)(script);
    });
    vi.stubGlobal('Node', class {});
    globalThis.Engine = { ...globalThis.Engine, Request: { fetchBrowser } };
    return fetchBrowser;
}

// ================================ the API and the vault ================================

function createSite({ mangas = [], busy = 0 } = {}) {
    const site = { log: [], busy, referers: [], accepts: [], veilRequests: [] };
    const json = (value, status = 200) =>
        new Response(JSON.stringify(value), {
            status,
            headers: { 'content-type': 'application/json' },
        });
    site.handle = async (request) => {
        const url = new URL(request.url);
        const path = url.pathname;
        site.log.push(`${request.method} ${url.host}${path}`);
        if (url.host === 'vault.lunarx.cz' || url.host === 'img.other.test') {
            if (path.includes('/veil/')) {
                site.veilRequests.push(path);
                return new Response(
                    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="400" height="600">' +
                        '<image x="10" y="20" width="100" height="50" xlink:href="data:image/png;base64,UEFUQ0g="/></svg>',
                    { headers: { 'content-type': 'image/svg+xml' } },
                );
            }
            site.referers.push(request.headers.get('x-referer'));
            site.accepts.push(request.headers.get('accept'));
            if (url.host === 'vault.lunarx.cz' && site.busy > 0) {
                site.busy--;
                return new Response('preparing', { status: 503 });
            }
            if (path.endsWith('/missing.png')) {
                return new Response('no', { status: 404, statusText: 'Not Found' });
            }
            return new Response(new Uint8Array([137, 80, 78, 71, 1]), {
                headers: { 'content-type': 'image/png' },
            });
        }
        if (path === '/api/manga/search') {
            const page = Number(url.searchParams.get('page'));
            const limit = Number(url.searchParams.get('limit'));
            return json({
                manga: mangas.slice((page - 1) * limit, page * limit),
                page,
                total_pages: Math.ceil(mangas.length / limit),
            });
        }
        if (path.startsWith('/api/manga/title/')) {
            const found = mangas.find((manga) => manga.slug === path.split('/').pop());
            return found ? json({ manga: found }) : json({ error: 'no' }, 404);
        }
        if (path.startsWith('/api/manga/password/info/')) {
            return json(site.passwords || { has_series_password: false, chapter_passwords: [] });
        }
        if (/^\/api\/manga\/[^/]+$/.test(path)) {
            return json({ data: site.chapters });
        }
        return new Response('not found', { status: 404, statusText: 'Not Found' });
    };
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input, init) => site.handle(new Request(input, init))),
    );
    return site;
}

function createConnector() {
    const listeners = {};
    globalThis.Engine = {
        ...globalThis.Engine,
        Settings: {
            addEventListener: vi.fn((name, listener) => (listeners[name] = listener)),
            save: vi.fn(),
        },
    };
    const connector = new Lunar.default();
    connector.wait = vi.fn(async () => undefined);
    connector.listeners = listeners;
    return connector;
}

const chapterOf = (slug, number, lang = 'en', locked = false) => ({
    id: JSON.stringify({ slug, chapter: number, lang, locked }),
});

const payloadOf = (uri) =>
    JSON.parse(Buffer.from(new URL(uri).searchParams.get('payload'), 'base64').toString());

describe('LunarAnimes', () => {
    it('should be the connector of the site, which takes its pages and the ones of its earlier domains', () => {
        const connector = createConnector();
        expect(connector.id).toBe('lunaranimes');
        expect(connector.url).toBe('https://lunarx.cz');
        expect([connector.apiUrl, connector.cdnUrl]).toEqual([
            'https://api.lunarx.cz',
            'https://vault.lunarx.cz',
        ]);
        expect(connector.links.login).toBe('https://lunarx.cz/login');
        for (const href of [
            'https://lunarx.cz/manga/the-cliff',
            'https://lunarx.cz/manga/the-cliff/3?lang=en',
            'https://lunarx.to/manga/the-cliff',
            'https://lunaranime.ru/manga/x',
        ]) {
            expect(connector.canHandleURI(new URL(href))).toBe(true);
        }
        for (const href of [
            'https://lunarx.cz/',
            'https://lunarx.cz/novel/x',
            'https://example.org/manga/x',
        ]) {
            expect(connector.canHandleURI(new URL(href))).toBe(false);
        }
    });

    it('should follow the domain of the settings, with its API and its CDN', async () => {
        const site = createSite({ mangas: [{ slug: 'a', title: 'A' }] });
        const connector = createConnector();
        connector.config.url.value = 'https://lunar.example/ ';
        connector.listeners.saved();

        await connector._getMangas();

        expect(site.log).toEqual(['GET api.lunar.example/api/manga/search']);
        expect(fetch.mock.calls[0][0].headers.get('x-referer')).toBe('https://lunar.example/');
        expect(connector.cdnUrl).toBe('https://vault.lunar.example');
        expect(connector.canHandleURI(new URL('https://lunar.example/manga/a'))).toBe(true);
    });

    it('should not open the page of the site in a window to get going: the page closes such a window', async () => {
        const fetchBrowser = stubEngine([]);
        const connector = createConnector();
        await connector.initialize();
        expect(connector.initialized).toBe(true);
        expect(fetchBrowser).not.toHaveBeenCalled();
    });

    describe('the mangas', () => {
        const mangas = Array.from({ length: 265 }, (_, index) => ({
            slug: `manga-${index}`,
            title: `Manga ${index}`,
        }));

        it('should list the mangas of all the pages of the search, 100 a page, two requests in a second', async () => {
            const site = createSite({ mangas });
            const connector = createConnector();
            const list = await connector._getMangas();
            expect(list).toHaveLength(265);
            expect(list[0]).toEqual({ id: 'manga-0', title: 'Manga 0' });
            expect(list[264]).toEqual({ id: 'manga-264', title: 'Manga 264' });
            expect(site.log).toEqual([
                'GET api.lunarx.cz/api/manga/search',
                'GET api.lunarx.cz/api/manga/search',
                'GET api.lunarx.cz/api/manga/search',
            ]);
            const request = fetch.mock.calls[0][0];
            expect(request.url).toBe(
                'https://api.lunarx.cz/api/manga/search?page=1&limit=100&sort=relevance',
            );
            expect(request.headers.get('x-referer')).toBe('https://lunarx.cz/');
            // the third request waits for the rest of the second of the first two
            expect(connector.wait).toHaveBeenCalledTimes(1);
        });

        it('should count the requests of the update of the list', async () => {
            createSite({ mangas });
            const connector = createConnector();
            connector.isUpdating = true;
            await connector._getMangas();
            expect(connector.updateProgress.requests).toBe(3);
        });

        it('should fail with the status when the search is refused', async () => {
            vi.stubGlobal(
                'fetch',
                vi.fn(async () => new Response('', { status: 500, statusText: 'Server Error' })),
            );
            await expect(createConnector()._getMangas()).rejects.toThrow(
                'Failed to receive content from "https://api.lunarx.cz/api/manga/search?page=1&limit=100&sort=relevance" (status: 500) - Server Error',
            );
        });

        it('should take a manga from the address of its page, or of one of its chapters', async () => {
            createSite({ mangas });
            const connector = createConnector();
            // a manga that is made looks at the titles on the device, and tells the document: there are none here
            connector.existingMangas = undefined;
            for (const href of [
                'https://lunarx.cz/manga/manga-7',
                'https://lunarx.cz/manga/manga-7/12?lang=de',
            ]) {
                const manga = await connector._getMangaFromURI(new URL(href));
                expect([manga.id, manga.title]).toEqual(['manga-7', 'Manga 7']);
            }
        });

        it('should call a manga by its slug when the site does not tell its title', async () => {
            createSite({ mangas });
            const connector = createConnector();
            connector.existingMangas = undefined;
            const manga = await connector._getMangaFromURI(
                new URL('https://lunarx.cz/manga/unknown-one'),
            );
            expect([manga.id, manga.title]).toEqual(['unknown-one', 'unknown-one']);
        });
    });

    describe('the chapters', () => {
        function chapters(passwords) {
            const site = createSite();
            site.chapters = [
                { chapter: '3', chapter_title: '', language: 'en' },
                { chapter: '2.0', chapter_title: 'The Fall', language: 'en' },
                { chapter: '1.00', chapter_title: 'Chapter 1: Start', language: 'de' },
                { chapter: '1', chapter_title: 'Volume 1', language: 'en' },
                { chapter: '0.5', chapter_title: 'Ch.0.5 Preview', language: 'en' },
                { chapter: '4.50', chapter_title: null, language: 'fr' },
            ];
            site.passwords = passwords;
            return createConnector()._getChapters({ id: 'the-cliff' });
        }

        it('should name the chapters, oldest first, in the language that they are in', async () => {
            const list = await chapters({
                has_series_password: false,
                chapter_passwords: [
                    { chapter_number: '2.0', language: null },
                    { chapter_number: '1.00', language: 'de' },
                    { chapter_number: '3', language: 'fr' },
                ],
            });
            expect(list.map((chapter) => chapter.title)).toEqual([
                'Chapter 4.50',
                'Ch.0.5 Preview',
                'Volume 1',
                '🔒 Chapter 1: Start',
                '🔒 Chapter 2: The Fall',
                'Chapter 3',
            ]);
            expect(list.map((chapter) => chapter.language)).toEqual([
                'fr',
                'en',
                'en',
                'de',
                'en',
                'en',
            ]);
        });

        it('should hold in the id what the pages need, and whether the chapter is locked', async () => {
            const list = await chapters({
                has_series_password: false,
                chapter_passwords: [{ chapter_number: '1.00', language: 'de' }],
            });
            expect(JSON.parse(list[3].id)).toEqual({
                slug: 'the-cliff',
                chapter: '1.00',
                lang: 'de',
                locked: true,
            });
            expect(JSON.parse(list[2].id)).toEqual({
                slug: 'the-cliff',
                chapter: '1',
                lang: 'en',
                locked: false,
            });
        });

        it('should lock every chapter of a series that has a password', async () => {
            const list = await chapters({ has_series_password: true, chapter_passwords: [] });
            expect(list.every((chapter) => chapter.title.startsWith('🔒 '))).toBe(true);
            expect(list.every((chapter) => JSON.parse(chapter.id).locked)).toBe(true);
        });
    });

    describe('the pages of a chapter', () => {
        it('should read the images from the reader of the page of the chapter, each with its veil, in a hidden window that blocks nothing', async () => {
            const fetchBrowser = stubEngine([
                createPage({
                    props: {
                        ...CHAPTER,
                        images: imagesOf([
                            pageImage(2),
                            'https://api.lunarx.cz/api/manga/pg/ad-1',
                            pageImage(1),
                        ]),
                    },
                    requests: [
                        { url: pageImage(1), type: 'img' },
                        { url: pageVeil(1) },
                        { url: pageVeil(2) },
                        { url: 'https://other.test/x_page_1_.svg' },
                    ],
                }),
            ]);
            const uris = await createConnector()._getPages(chapterOf('the-cliff', '1', 'de'));

            // in the order of their numbers, without the page between the pages
            expect(uris.map(payloadOf)).toEqual([
                { url: pageImage(1), referer: 'https://lunarx.cz/', veil: pageVeil(1) },
                { url: pageImage(2), referer: 'https://lunarx.cz/', veil: pageVeil(2) },
            ]);
            expect(fetchBrowser).toHaveBeenCalledTimes(1);
            const [request, preload, , preferences, timeout] = fetchBrowser.mock.calls[0];
            expect(request.url).toBe('https://lunarx.cz/manga/the-cliff/1?lang=de');
            expect(timeout).toBe(90000);
            // the page takes blocked advertisements for a blocking extension and closes the window
            expect(preferences).toEqual({ blacklist: false, images: true });
            expect(preload).toContain('performance.setResourceTimingBufferSize(10000);');
            expect(preload).toContain("indexedDB.deleteDatabase('lunar-serenity')");
        });

        it('should clear the storage of the site before the first chapter only', async () => {
            const page = () =>
                createPage({
                    props: { ...CHAPTER, images: imagesOf([pageImage(1)]) },
                    requests: [{ url: pageVeil(1) }],
                });
            const fetchBrowser = stubEngine([page(), page()]);
            const connector = createConnector();
            await connector._getPages(chapterOf('the-cliff', '1', 'de'));
            await connector._getPages(chapterOf('the-cliff', '1', 'de'));
            expect(fetchBrowser.mock.calls[0][1]).toContain('lunar-serenity');
            expect(fetchBrowser.mock.calls[1][1]).not.toContain('lunar-serenity');
            expect(fetchBrowser.mock.calls[1][1]).toContain('setResourceTimingBufferSize');
        });

        it('should go down the chapter for the veils, and end with a way down that brought no new one', async () => {
            vi.useFakeTimers();
            const page = createPage({
                props: { ...CHAPTER, images: imagesOf([pageImage(1), pageImage(2), pageImage(3)]) },
                height: 1500,
                // page 2 has no veil, the veil of page 3 comes when the page is far enough down
                requests: [{ url: pageVeil(1) }, { url: pageVeil(3), at: 1200 }],
            });
            stubEngine([page]);
            const pages = createConnector()._getPages(chapterOf('the-cliff', '1', 'de'));
            await vi.advanceTimersByTimeAsync(5000);

            expect((await pages).map((uri) => payloadOf(uri).veil)).toEqual([
                pageVeil(1),
                undefined,
                pageVeil(3),
            ]);
            // the page is shown small and goes down a screen at a time, and down again from the top
            expect(page.document.documentElement.style.zoom).toBe('0.05');
            expect(page.scrolls.slice(0, 8)).toEqual([0, 600, 1200, 1800, 0, 600, 1200, 1800]);
        });

        it('should take the list of this chapter, and no list of made-up images or of another chapter', async () => {
            stubEngine([
                createPage({
                    hooks: [
                        {
                            ...CHAPTER,
                            images: imagesOf(['https://api.lunarx.cz/api/cdn/p/fake1.png']),
                        },
                        { ...CHAPTER, chapter: '2', images: imagesOf(['https://x.test/2.png']) },
                        {
                            data: {
                                ...CHAPTER,
                                images: imagesOf(['https://img.other.test/real.png']),
                            },
                        },
                    ],
                }),
            ]);
            const uris = await createConnector()._getPages(chapterOf('the-cliff', '1', 'de'));
            expect(uris.map((uri) => payloadOf(uri).url)).toEqual([
                'https://img.other.test/real.png',
            ]);
        });

        it('should read the values of the state only, and never call a getter', async () => {
            const getter = vi.fn(() => 'https://x.test/trap.png');
            const trap = {};
            Object.defineProperty(trap, 'url', { get: getter, enumerable: true });
            vi.useFakeTimers();
            stubEngine([createPage({ props: { ...CHAPTER, images: [trap] } })]);
            const pages = createConnector()._getPages(chapterOf('the-cliff', '1', 'de'));
            const failure = expect(pages).rejects.toThrow('The chapter did not load on Lunar');
            await vi.advanceTimersByTimeAsync(61000);
            await failure;
            expect(getter).not.toHaveBeenCalled();
        });

        it('should keep the referrer of the page of the chapter for an image that is not on the CDN of the site', async () => {
            stubEngine([
                createPage({
                    props: {
                        ...CHAPTER,
                        images: imagesOf(['https://img.other.test/a_page_1_.png', pageImage(2)]),
                    },
                    requests: [{ url: pageVeil(1) }, { url: pageVeil(2) }],
                }),
            ]);
            const uris = await createConnector()._getPages(chapterOf('the-cliff', '1', 'de'));
            expect(uris.map((uri) => payloadOf(uri).referer)).toEqual([
                'https://lunarx.cz/manga/the-cliff/1?lang=de',
                'https://lunarx.cz/',
            ]);
        });

        it('should wait for the reader to get the images', async () => {
            vi.useFakeTimers();
            const page = createPage({ props: { className: 'loading' } });
            const fetchBrowser = stubEngine([page]);
            setTimeout(
                () =>
                    page.set({ props: { ...CHAPTER, images: imagesOf(['https://x.test/1.png']) } }),
                3000,
            );
            const pages = createConnector()._getPages(chapterOf('the-cliff', '1', 'de'));
            await vi.advanceTimersByTimeAsync(3500);
            expect(await pages).toHaveLength(1);
            expect(fetchBrowser).toHaveBeenCalledTimes(1);
        });

        it('should leave the window hidden for a check that the page finishes by itself in a moment', async () => {
            vi.useFakeTimers();
            const page = createPage({ widgets: ['cf-turnstile-response'] });
            const fetchBrowser = stubEngine([page]);
            setTimeout(
                () =>
                    page.set({ props: { ...CHAPTER, images: imagesOf(['https://x.test/1.png']) } }),
                4000,
            );
            const pages = createConnector()._getPages(chapterOf('the-cliff', '1', 'de'));
            await vi.advanceTimersByTimeAsync(4500);
            expect(await pages).toHaveLength(1);
            expect(fetchBrowser).toHaveBeenCalledTimes(1);
        });

        it('should load the page again in a window that is shown when the check stays', async () => {
            vi.useFakeTimers();
            const shown = createPage({ widgets: ['cf-turnstile-response'] });
            const fetchBrowser = stubEngine([
                createPage({ widgets: ['cf-turnstile-response'] }),
                shown,
            ]);
            // the visitor does the check in the window that is shown
            setTimeout(
                () =>
                    shown.set({
                        props: { ...CHAPTER, images: imagesOf(['https://x.test/1.png']) },
                    }),
                20000,
            );
            const pages = createConnector()._getPages(chapterOf('the-cliff', '1', 'de'));
            await vi.advanceTimersByTimeAsync(5000);
            expect(fetchBrowser).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(20000);
            expect(await pages).toHaveLength(1);
            const [request, , , preferences, timeout] = fetchBrowser.mock.calls[1];
            expect(request.url).toBe('https://lunarx.cz/manga/the-cliff/1?lang=de');
            expect(timeout).toBe(210000);
            expect(preferences).toEqual({ blacklist: false, images: true, show: true });
        });

        it.each([
            ['a puzzle of hCaptcha', ['frame=challenge']],
            ['a widget of hCaptcha', ['h-captcha-response']],
        ])('should show the window for %s as well', async (_, widgets) => {
            vi.useFakeTimers();
            const fetchBrowser = stubEngine([
                createPage({ widgets }),
                createPage({ props: { ...CHAPTER, images: imagesOf(['https://x.test/1.png']) } }),
            ]);
            const pages = createConnector()._getPages(chapterOf('the-cliff', '1', 'de'));
            await vi.advanceTimersByTimeAsync(5500);
            expect(await pages).toHaveLength(1);
            expect(fetchBrowser.mock.calls[1][3]).toEqual({
                blacklist: false,
                images: true,
                show: true,
            });
        });

        it('should say that the check was not done when it stays in the window that is shown', async () => {
            vi.useFakeTimers();
            stubEngine([
                createPage({ widgets: ['cf-turnstile-response'] }),
                createPage({ widgets: ['cf-turnstile-response'] }),
            ]);
            const pages = createConnector()._getPages(chapterOf('the-cliff', '1', 'de'));
            const failure = expect(pages).rejects.toThrow(
                'The check of Lunar was not done in time',
            );
            await vi.advanceTimersByTimeAsync(5000 + 181000);
            await failure;
        });

        it('should say that the chapter did not load when the reader shows nothing in a minute', async () => {
            vi.useFakeTimers();
            const fetchBrowser = stubEngine([createPage({ react: false })]);
            const pages = createConnector()._getPages(chapterOf('the-cliff', '1', 'de'));
            const failure = expect(pages).rejects.toThrow('The chapter did not load on Lunar');
            await vi.advanceTimersByTimeAsync(61000);
            await failure;
            expect(fetchBrowser).toHaveBeenCalledTimes(1);
        });

        it('should say that a chapter is unlocked with ad points, with its price and the balance', async () => {
            stubEngine([createPage({ hooks: [{ ...CHAPTER, price: 30, balance: 12 }] })]);
            await expect(
                createConnector()._getPages(chapterOf('the-cliff', '1', 'de')),
            ).rejects.toThrow('unlocked with the ad points of Lunar (price 30, balance 12)');
        });

        it('should ask for a login when the site wants an account, and pass on any other refusal', async () => {
            stubEngine([
                createPage({
                    props: { reason: 'account_required', message: 'Sign in to keep reading' },
                }),
                createPage({ props: { reason: 'region', message: 'Not in your region' } }),
            ]);
            const connector = createConnector();
            await expect(connector._getPages(chapterOf('the-cliff', '1', 'de'))).rejects.toThrow(
                'Lunar gives its chapters to an account that is logged in',
            );
            await expect(connector._getPages(chapterOf('the-cliff', '1', 'de'))).rejects.toThrow(
                'Not in your region',
            );
        });

        it('should say what to do when the window is closed before the chapter was read', async () => {
            const fetchBrowser = stubEngine([]);
            fetchBrowser.mockRejectedValueOnce(
                new Error(
                    'The window for "https://lunarx.cz/manga/the-cliff/1?lang=de" was closed before the page finished loading!',
                ),
            );
            await expect(
                createConnector()._getPages(chapterOf('the-cliff', '1', 'de')),
            ).rejects.toThrow('The window of Lunar was closed before the chapter was read.');
        });

        it('should read one chapter after the other, also after a chapter that failed', async () => {
            const order = [];
            const fetchBrowser = stubEngine([]);
            let release;
            fetchBrowser
                .mockImplementationOnce(async (request) => {
                    order.push(`open ${request.url}`);
                    await new Promise((resolve) => {
                        release = resolve;
                    });
                    order.push('close first');
                    throw new Error('first failed');
                })
                .mockImplementationOnce(async (request) => {
                    order.push(`open ${request.url}`);
                    return { pages: ['https://x.test/1.png'], veils: [] };
                });
            const connector = createConnector();
            const first = connector._getPages(chapterOf('a', '1'));
            const second = connector._getPages(chapterOf('b', '2'));
            await vi.waitFor(() => expect(release).toBeTypeOf('function'));
            expect(order).toEqual(['open https://lunarx.cz/manga/a/1?lang=en']);
            release();
            await expect(first).rejects.toThrow('first failed');
            expect(await second).toHaveLength(1);
            expect(order).toEqual([
                'open https://lunarx.cz/manga/a/1?lang=en',
                'close first',
                'open https://lunarx.cz/manga/b/2?lang=en',
            ]);
        });

        it('should not do anything for a chapter that is locked', async () => {
            const fetchBrowser = stubEngine([]);
            await expect(
                createConnector()._getPages(chapterOf('the-cliff', '1', 'en', true)),
            ).rejects.toThrow('Chapter is password-protected and cannot be downloaded.');
            expect(fetchBrowser).not.toHaveBeenCalled();
        });

        it('should give the reader script the chapter and the host of the CDN as texts, whatever they hold', () => {
            const script = Lunar.readerScript('a"b', '1.00', 'en', 'vault.lunarx.cz', {
                timeout: 1,
                grace: 2,
            });
            expect(script).toContain('read("a\\"b", "1.00", "en", "vault.lunarx.cz", step)');
            expect(script).toContain(Lunar.READER);
        });

        it('should read the number of a page from the address of its image or of its veil', () => {
            expect(Lunar.pageNumberOf(pageImage(12))).toBe(12);
            expect(Lunar.pageNumberOf('https://x.test/a/b_page_3_/c.png')).toBeNull();
            expect(Lunar.pageNumberOf('https://x.test/ad.png')).toBeNull();
            expect(Lunar.pageNumberOf('not an address')).toBeNull();
        });
    });

    describe('the images', () => {
        it('should fetch an image with the referrer of the payload, and the types that a browser takes', async () => {
            const site = createSite();
            const connector = createConnector();
            const image = await connector._handleConnectorURI({
                url: 'https://vault.lunarx.cz/cdn/a/1.png',
                referer: 'https://lunarx.cz/',
            });
            expect(image.mimeType).toBe('image/png');
            expect(Array.from(image.data)).toEqual([137, 80, 78, 71, 1]);
            expect(site.referers).toEqual(['https://lunarx.cz/']);
            expect(site.accepts).toEqual([
                'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
            ]);
        });

        it('should refuse an image that the server does not give', async () => {
            createSite();
            await expect(
                createConnector()._handleConnectorURI({
                    url: 'https://vault.lunarx.cz/cdn/missing.png',
                    referer: 'https://lunarx.cz/',
                }),
            ).rejects.toThrow(
                'Failed to receive content from "https://vault.lunarx.cz/cdn/missing.png" (status: 404) - Not Found',
            );
        });

        it('should wait when more than four images are asked for in a second, the images of the CDN only', async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(Date.UTC(2026, 9, 19, 12, 0, 0));
            createSite();
            const connector = createConnector();
            const get = (url) =>
                connector._handleConnectorURI({ url, referer: 'https://lunarx.cz/' });
            for (const name of ['a', 'b', 'c', 'd', 'e']) {
                await get(`https://img.other.test/${name}.png`);
            }
            expect(connector.wait).not.toHaveBeenCalled();
            for (const number of [1, 2, 3, 4]) {
                await get(`https://vault.lunarx.cz/cdn/${number}.png`);
            }
            expect(connector.wait).not.toHaveBeenCalled();
            await get('https://vault.lunarx.cz/cdn/5.png');
            expect(connector.wait).toHaveBeenCalledTimes(1);
            expect(connector.wait).toHaveBeenCalledWith(1000);
        });

        it('should ask the vault again while it prepares a file, 600 ms longer each time', async () => {
            createSite({ busy: 2 });
            const connector = createConnector();
            const image = await connector._handleConnectorURI({
                url: 'https://vault.lunarx.cz/cdn/a/1.png',
                referer: 'https://lunarx.cz/',
            });
            expect(Array.from(image.data)).toEqual([137, 80, 78, 71, 1]);
            expect(connector.wait.mock.calls).toEqual([[600], [1200]]);
        });

        it('should give up on a file that the vault keeps preparing', async () => {
            createSite({ busy: 10 });
            const connector = createConnector();
            await expect(
                connector._handleConnectorURI({
                    url: 'https://vault.lunarx.cz/cdn/a/1.png',
                    referer: 'https://lunarx.cz/',
                }),
            ).rejects.toThrow('(status: 503)');
            expect(connector.wait).toHaveBeenCalledTimes(4);
        });

        it('should draw the patches of the veil over the page, scaled to its size, and give a JPEG', async () => {
            const site = createSite();
            const drawn = [];
            const bitmaps = [];
            vi.stubGlobal(
                'createImageBitmap',
                vi.fn(async (blob) => {
                    const bytes = new Uint8Array(await blob.arrayBuffer());
                    const bitmap = { width: 800, height: 1200, bytes: Array.from(bytes) };
                    bitmaps.push(bitmap);
                    return bitmap;
                }),
            );
            vi.stubGlobal(
                'OffscreenCanvas',
                class {
                    constructor(width, height) {
                        this.size = [width, height];
                    }
                    getContext() {
                        return { drawImage: (...args) => drawn.push(args) };
                    }
                    async convertToBlob(options) {
                        this.options = options;
                        return new Blob([new Uint8Array([255, 216, 255])], { type: options.type });
                    }
                },
            );
            const image = await createConnector()._handleConnectorURI({
                url: 'https://vault.lunarx.cz/cdn/a/2.png',
                referer: 'https://lunarx.cz/',
                veil: 'https://vault.lunarx.cz/cdn/veil/2.svg',
            });
            expect(site.veilRequests).toEqual(['/cdn/veil/2.svg']);
            expect(image.mimeType).toBe('image/jpeg');
            expect(Array.from(image.data)).toEqual([255, 216, 255]);
            // the page, then the patch of the veil (400 x 600) at its place on the page (800 x 1200)
            expect(bitmaps[1].bytes).toEqual(Array.from(Buffer.from('PATCH')));
            expect(drawn).toEqual([
                [bitmaps[0], 0, 0],
                [bitmaps[1], 20, 40, 200, 100],
            ]);
        });

        it('should read a veil, and refuse one with a number that it cannot read', () => {
            const veil = Lunar.parseVeil(
                '<svg width="800" height="1200"><image x="1.5" y="2" width="3" height="4" href="data:image/png;base64,AQID"/>' +
                    '<image x="0" y="0" width="1" height="1" xlink:href="data:image/webp;base64,BAU="/></svg>',
            );
            expect({
                ...veil,
                patches: veil.patches.map((patch) => ({
                    ...patch,
                    bytes: Array.from(patch.bytes),
                })),
            }).toEqual({
                width: 800,
                height: 1200,
                patches: [
                    { x: 1.5, y: 2, width: 3, height: 4, bytes: [1, 2, 3] },
                    { x: 0, y: 0, width: 1, height: 1, bytes: [4, 5] },
                ],
            });
            expect(Lunar.parseVeil('not an svg')).toBeNull();
            expect(() => Lunar.parseVeil('<svg width="a" height="1"></svg>')).toThrow(
                'Failed to parse page veil!',
            );
        });
    });

    describe('the limit of requests', () => {
        it('should let two requests through in a second, and wait for the rest of the second for the third', async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(Date.UTC(2026, 9, 19, 12, 0, 0));
            const connector = createConnector();
            await connector._throttle();
            vi.setSystemTime(Date.UTC(2026, 9, 19, 12, 0, 0, 300));
            await connector._throttle();
            expect(connector.wait).not.toHaveBeenCalled();
            vi.setSystemTime(Date.UTC(2026, 9, 19, 12, 0, 0, 400));
            await connector._throttle();
            expect(connector.wait).toHaveBeenCalledWith(600);
            vi.setSystemTime(Date.UTC(2026, 9, 19, 12, 0, 2));
            await connector._throttle();
            await connector._throttle();
            expect(connector.wait).toHaveBeenCalledTimes(1);
        });

        it('should put the requests that are made at the same time in a line', async () => {
            createSite({ mangas: [{ slug: 'a', title: 'A' }] });
            const connector = createConnector();
            const waits = [];
            connector.wait = vi.fn(async (time) => waits.push(time));
            await Promise.all([1, 2, 3, 4, 5].map(() => connector._throttle()));
            expect(waits).toHaveLength(3);
        });
    });
});

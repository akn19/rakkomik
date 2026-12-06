// Voratoon: the domain of the website is a setting, and the data come from the flight answers of the pages of the website
// (the header `RSC: 1`), as the extension of Keiyoushi (id/voratoon) has it since 2026-11-14. The answers here have the
// shape that the website gave on 2026-12-06: a row of a module, a text row and the props of the page.

let Voratoon = null;

beforeAll(async () => {
    Voratoon = await import('../mjs/connectors/Voratoon.mjs');
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete globalThis.Engine;
});

/**
 * A flight answer of React around `props`: a module row, a text row whose length counts bytes (with a newline in it), a
 * hint and the props of the page in a JSON row.
 */
function flight(props) {
    const text = 'a – b\nc';
    return [
        '1:I[57121,[],"LoadingBoundaryProvider"]\n',
        `2:T${Buffer.byteLength(text).toString(16)},${text}`,
        ':HL["/_next/static/css/a.css","style"]\n',
        `3:${JSON.stringify(['$', 'div', null, { children: ['$', '$L1', null, props] }])}\n`,
    ].join('');
}

/**
 * The website: `routes` answers the path of a request with its query, every request is kept with its headers.
 */
function createSite(routes = {}) {
    const requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            const url = new URL(request.url);
            requests.push({ url: request.url, headers: request.headers });
            const route = routes[url.pathname + url.search];
            if (!route) {
                return new Response('Not found', { status: 404, statusText: 'Not Found' });
            }
            return typeof route === 'function'
                ? route()
                : new Response(flight(route), { headers: { 'content-type': 'text/x-component' } });
        }),
    );
    return requests;
}

let storedList;

afterEach(() => {
    storedList = undefined;
});

function createConnector() {
    const listeners = {};
    globalThis.Engine = {
        Settings: {
            addEventListener: vi.fn((name, listener) => (listeners[name] = listener)),
            save: vi.fn(),
        },
        Request: { fetchUI: vi.fn() },
        Storage: {
            sanatizePath: (title) => title,
            // the list of the last update (`storedList`); none before the first one
            loadMangaList: vi.fn(async () =>
                storedList ? storedList : Promise.reject(new Error('no list')),
            ),
        },
    };
    // a new manga tells the page about its status
    vi.stubGlobal('document', { dispatchEvent: vi.fn() });
    vi.stubGlobal('EventListener', { onMangaStatusChanged: 'onMangaStatusChanged' });
    const connector = new Voratoon.default();
    connector.wait = vi.fn(async () => undefined);
    return { connector, listeners };
}

const seriesOf = (id, slug, title, updatedAt) => ({ id, updatedAt, data: { slug, title } });

const payloadOf = (uri) =>
    JSON.parse(Buffer.from(new URL(uri).searchParams.get('payload'), 'base64').toString());

const SERIES = {
    series: [seriesOf(7488, 'swordmasters-youngest-son', ' Swordmaster’s Youngest Son ')],
    chapters: [
        { id: 3, data: { index: 224, title: null } },
        { id: 2, chapterIndex: 223.5, data: { title: ' Special ' } },
        { id: 1, data: { index: 1.0, title: '' } },
    ],
    isAuthenticated: false,
};

describe('Voratoon', () => {
    it('should read the values of the rows of a flight answer, a text row by the bytes of its length', () => {
        const values = Voratoon.flightValues(flight({ a: 1 }));
        expect(values).toEqual([['$', 'div', null, { children: ['$', '$L1', null, { a: 1 }] }]]);
        expect(Voratoon.findInFlight(flight({ a: 1, b: [{ c: 2 }] }), ['c'])).toEqual({ c: 2 });
        expect(Voratoon.findInFlight(flight({ a: 1 }), ['z'])).toBeUndefined();
    });

    // a series of the list with its latest chapter
    const listed = (id, slug, title, chapterDate, extra = {}) => ({
        ...seriesOf(id, slug, title, '2026-12-06T10:30:34.162Z'),
        chapters: chapterDate ? [{ id: id * 10, chapterIndex: 5, createdAt: chapterDate }] : [],
        ...extra,
        data: { slug, title, ...extra.data },
    });

    it('should take every page of the list in A-Z order, with the date of the latest chapter, three pages at a time', async () => {
        const pages = 5;
        const routes = {};
        for (let page = 1; page <= pages; page++) {
            routes[`/browse?page=${page}&sort=az`] = {
                series: [
                    listed(
                        page,
                        `comic-${page}`,
                        ` Comic ${page} `,
                        `2026-11-0${page}T00:00:00.000Z`,
                    ),
                ],
                seriesMeta: { total: pages, page, lastPage: pages },
            };
        }
        routes['/browse?page=1&sort=az'].series.push(listed(9, null, 'No Chapter', null));
        const requests = createSite(routes);
        const { connector } = createConnector();

        const mangas = await connector._getMangas();

        expect(mangas).toEqual([
            { id: 'comic-1', title: 'Comic 1', updated: Date.UTC(2026, 10, 1) },
            // without a chapter: the date of the series
            { id: '9', title: 'No Chapter', updated: Date.UTC(2026, 11, 6, 10, 30, 34, 162) },
            ...[2, 3, 4, 5].map((page) => ({
                id: `comic-${page}`,
                title: `Comic ${page}`,
                updated: Date.UTC(2026, 10, page),
            })),
        ]);
        expect(requests).toHaveLength(5);
        // as the navigation of the website asks for a page
        const { headers } = requests[0];
        expect(headers.get('rsc')).toBe('1');
        expect(headers.get('x-sec-fetch-site')).toBe('same-origin');
        expect(headers.get('x-referer')).toBe('https://voratoon.co/');
    });

    it('should start three requests a second', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.UTC(2026, 11, 6, 12));
        const { connector } = createConnector();
        const waits = [];
        connector.wait = vi.fn(async (time) => waits.push(Math.round(time)));
        await Promise.all([1, 2, 3, 4].map(() => connector._pace()));
        expect(waits).toEqual([333, 667, 1000]);
        vi.useRealTimers();
    });

    it('should ask a page once more when it fails', async () => {
        let fails = 1;
        createSite({
            '/browse?page=1&sort=az': () => {
                if (fails-- > 0) {
                    return new Response('busy', { status: 502, statusText: 'Bad Gateway' });
                }
                return new Response(
                    flight({
                        series: [listed(1, 'a', 'A', null)],
                        seriesMeta: { page: 1, lastPage: 1 },
                    }),
                );
            },
        });
        const { connector } = createConnector();
        expect((await connector._getMangas()).map((manga) => manga.id)).toEqual(['a']);
        expect(connector.wait).toHaveBeenCalledWith(1000);
    });

    it('should update a stored list from the newest pages, up to the series that were updated before it', async () => {
        storedList = [
            { id: 'old', title: 'Old', updated: Date.UTC(2026, 10, 1) },
            { id: 'moved', title: 'Moved', updated: Date.UTC(2026, 11, 1) },
            { id: 'newest-before', title: 'Newest Before', updated: Date.UTC(2026, 11, 5) },
        ];
        const requests = createSite({
            '/browse?page=1&sort=new': {
                series: [
                    // pinned first, whatever its date
                    listed(1, 'pinned', 'Pinned', '2026-10-01T00:00:00.000Z', {
                        data: { isPinned: true },
                    }),
                    listed(2, 'brand-new', 'Brand New', '2026-12-06T09:00:00.000Z'),
                    listed(3, 'moved', 'Moved', '2026-12-06T08:00:00.000Z'),
                ],
                seriesMeta: { page: 1, lastPage: 300 },
            },
            '/browse?page=2&sort=new': {
                series: [
                    listed(4, 'late', 'Late', '2026-12-05T00:30:00.000Z'),
                    listed(5, 'older', 'Older', '2026-12-04T00:00:00.000Z'),
                ],
                seriesMeta: { page: 2, lastPage: 300 },
            },
        });
        const { connector } = createConnector();

        const mangas = await connector._getMangas();

        expect(requests.map(({ url }) => new URL(url).search)).toEqual([
            '?page=1&sort=new',
            '?page=2&sort=new',
        ]);
        expect(mangas).toEqual([
            { id: 'old', title: 'Old', updated: Date.UTC(2026, 10, 1) },
            { id: 'moved', title: 'Moved', updated: Date.UTC(2026, 11, 6, 8) },
            { id: 'newest-before', title: 'Newest Before', updated: Date.UTC(2026, 11, 5) },
            { id: 'pinned', title: 'Pinned', updated: Date.UTC(2026, 9, 1) },
            { id: 'brand-new', title: 'Brand New', updated: Date.UTC(2026, 11, 6, 9) },
            // an hour before the newest date of the stored list is read as well
            { id: 'late', title: 'Late', updated: Date.UTC(2026, 11, 5, 0, 30) },
            { id: 'older', title: 'Older', updated: Date.UTC(2026, 11, 4) },
        ]);
    });

    it('should take the whole list when the stored list has no dates, or too much changed since', async () => {
        const routes = {
            '/browse?page=1&sort=az': {
                series: [listed(1, 'a', 'A', null)],
                seriesMeta: { page: 1, lastPage: 1 },
            },
        };
        for (let page = 1; page <= 25; page++) {
            routes[`/browse?page=${page}&sort=new`] = {
                series: [listed(page, `n${page}`, `N${page}`, '2026-12-06T00:00:00.000Z')],
                seriesMeta: { page, lastPage: 300 },
            };
        }
        const requests = createSite(routes);

        storedList = [{ id: 'x', title: 'X' }];
        expect((await createConnector().connector._getMangas()).map((manga) => manga.id)).toEqual([
            'a',
        ]);
        expect(requests.map(({ url }) => new URL(url).search)).toEqual(['?page=1&sort=az']);

        requests.length = 0;
        storedList = [{ id: 'x', title: 'X', updated: Date.UTC(2026, 0, 1) }];
        expect((await createConnector().connector._getMangas()).map((manga) => manga.id)).toEqual([
            'a',
        ]);
        // twenty of the newest pages, then the whole list
        expect(requests).toHaveLength(21);
        expect(new URL(requests[20].url).search).toBe('?page=1&sort=az');
    });

    it('should name the chapters after their number and title', async () => {
        createSite({ '/series/swordmasters-youngest-son': SERIES });
        const { connector } = createConnector();

        expect(await connector._getChapters({ id: 'swordmasters-youngest-son' })).toEqual([
            { id: '224', title: 'Chapter 224' },
            { id: '223.5', title: 'Chapter 223.5: Special' },
            { id: '1', title: 'Chapter 1' },
        ]);
    });

    it('should hand out the images of a chapter as images of the page of the chapter', async () => {
        const images = [
            'https://cdn.voratoon.com/img/224/000.jpg',
            'https://cdn.voratoon.com/img/224/001.jpg',
        ];
        createSite({
            '/series/swordmasters-youngest-son/chapter/224': {
                series: SERIES.series,
                chapter: { id: 3, chapterIndex: 224, data: { images } },
                chapters: SERIES.chapters,
            },
        });
        const { connector } = createConnector();

        const pages = await connector._getPages({
            id: '224',
            manga: { id: 'swordmasters-youngest-son' },
        });

        const referer = 'https://voratoon.co/series/swordmasters-youngest-son/chapter/224';
        expect(pages.map(payloadOf)).toEqual(images.map((url) => ({ url, referer })));
        expect(Engine.Request.fetchUI).not.toHaveBeenCalled();
    });

    it('should read the images from the reader of the page when the data of the chapter has none', async () => {
        createSite({
            '/series/a/chapter/2': {
                series: SERIES.series,
                chapter: { chapterIndex: 2, data: { images: [] } },
            },
        });
        const { connector } = createConnector();
        Engine.Request.fetchUI.mockResolvedValue(['https://cdn.voratoon.com/img/2/000.jpg']);

        const pages = await connector._getPages({ id: '2', manga: { id: 'a' } });

        expect(pages.map((uri) => payloadOf(uri).url)).toEqual([
            'https://cdn.voratoon.com/img/2/000.jpg',
        ]);
        const [request, script] = Engine.Request.fetchUI.mock.calls[0];
        expect(request.url).toBe('https://voratoon.co/series/a/chapter/2');
        expect(script).toContain('img[data-chapter-page]');
    });

    it('should fetch an image as an image of the page of its chapter', async () => {
        const requests = createSite({
            '/img/1.jpg': () =>
                new Response(new Uint8Array([255, 216]), {
                    headers: { 'content-type': 'image/jpeg' },
                }),
        });
        const { connector } = createConnector();

        const image = await connector._handleConnectorURI({
            url: 'https://voratoon.co/img/1.jpg',
            referer: 'https://voratoon.co/series/a/chapter/2',
        });

        expect([image.mimeType, Array.from(image.data)]).toEqual(['image/jpeg', [255, 216]]);
        expect(requests[0].headers.get('x-referer')).toBe('https://voratoon.co/series/a/chapter/2');
        expect(requests[0].headers.get('x-sec-fetch-dest')).toBe('image');
    });

    it('should say what is wrong with a page of the website', async () => {
        createSite({ '/series/a': { other: true } });
        const { connector } = createConnector();
        await expect(connector._getChapters({ id: 'b' })).rejects.toThrow(
            '(status: 404) - Not Found',
        );
        await expect(connector._getChapters({ id: 'a' })).rejects.toThrow(
            'The page "https://voratoon.co/series/a" holds no series and chapters.',
        );
    });

    it('should take a series from the link of the series or of one of its chapters', async () => {
        createSite({ '/series/swordmasters-youngest-son': SERIES });
        const { connector } = createConnector();
        for (const link of [
            'https://voratoon.co/series/swordmasters-youngest-son',
            'https://voratoon.co/series/swordmasters-youngest-son/chapter/224',
        ]) {
            const manga = await connector._getMangaFromURI(new URL(link));
            expect([manga.id, manga.title]).toEqual([
                'swordmasters-youngest-son',
                'Swordmaster’s Youngest Son',
            ]);
        }
        await expect(
            connector._getMangaFromURI(new URL('https://voratoon.co/browse')),
        ).rejects.toThrow('This is no link of a series of Voratoon');
    });

    it('should follow the domain of the settings, and still take the links of the earlier domains', async () => {
        const requests = createSite({ '/series/a': SERIES });
        const { connector, listeners } = createConnector();
        connector.config.url.value = 'https://voratoon.example/ ';
        listeners.saved();

        await connector._getChapters({ id: 'a' });

        expect(requests[0].url).toBe('https://voratoon.example/series/a');
        expect(requests[0].headers.get('x-origin')).toBe('https://voratoon.example');
        expect(connector.canHandleURI(new URL('https://voratoon.example/series/a'))).toBe(true);
        expect(connector.canHandleURI(new URL('https://v2.voratoon.com/series/a'))).toBe(true);
        expect(connector.canHandleURI(new URL('https://example.com/series/a'))).toBe(false);
    });
});

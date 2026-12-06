// Soul Scans (s2.soulscans.fit): an API of the LoneSeal family on the domain of the site (it moved from soulscans.asia,
// which is gone, on 2026-11-28), pages on Blogger in their full size, and pages that the site scrambles into tiles, as
// the extension of Keiyoushi (lib-multisrc/loneseal) has them. The answers here have the shape that the API gave that day.

let SoulScans = null;

beforeAll(async () => {
    SoulScans = await import('../mjs/connectors/SoulsSans.mjs');
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete globalThis.Engine;
});

const json = (value, status = 200) =>
    new Response(JSON.stringify(value), {
        status,
        headers: { 'content-type': 'application/json' },
    });

// the site: `route` answers a request, every request is kept
function createSite(route) {
    const requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            const url = new URL(request.url);
            requests.push(url);
            return route(url) || json({ message: 'Not Found' }, 404);
        }),
    );
    return requests;
}

function createConnector() {
    globalThis.Engine = {
        Settings: { save: vi.fn() },
        Storage: { sanatizePath: (title) => title },
    };
    // a new manga tells the page about its status
    vi.stubGlobal('document', { dispatchEvent: vi.fn() });
    vi.stubGlobal('EventListener', { onMangaStatusChanged: 'onMangaStatusChanged' });
    return new SoulScans.default();
}

const payloadOf = (uri) =>
    JSON.parse(Buffer.from(new URL(uri).searchParams.get('payload'), 'base64').toString());

const BLOGGER = 'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEgIPU';

describe('Soul Scans', () => {
    it('should take the list from the API on the domain of the site, with the date of the last update', async () => {
        const requests = createSite((url) => {
            if (url.pathname !== '/api/search') {
                return undefined;
            }
            const page = Number(url.searchParams.get('page'));
            return json({
                data:
                    page === 1
                        ? [
                              { slug: 'a', title: ' A ', updated_at: '2026-11-28T07:53:08.000Z' },
                              { slug: 'b', title: 'B', updated_at: null },
                          ]
                        : [],
                meta: { page, limit: 100, total: 2, total_pages: 1 },
            });
        });
        const connector = createConnector();

        const mangas = await connector._getMangas();

        expect(mangas).toEqual([
            { id: 'a', title: 'A', updated: Date.UTC(2026, 10, 28, 7, 53, 8) },
            { id: 'b', title: 'B', updated: undefined },
        ]);
        expect(requests[0].href).toBe(
            'https://s2.soulscans.fit/api/search?type=COMIC&page=1&limit=100',
        );
    });

    it('should take the number of pages from the first one, and ask for the others four at a time', async () => {
        const requests = createSite((url) => {
            if (url.pathname !== '/api/search') {
                return undefined;
            }
            const page = Number(url.searchParams.get('page'));
            // the shape of 2026-12-06: the numbers at the top, as texts
            return json({
                data: [{ slug: `s${page}`, title: `S${page}`, updated_at: null }],
                page: String(page),
                limit: '100',
                total: '3',
                total_pages: '3',
            });
        });
        const connector = createConnector();
        connector.wait = vi.fn(async () => undefined);

        const mangas = await connector._getMangas();

        expect(mangas.map((manga) => manga.id)).toEqual(['s1', 's2', 's3']);
        expect(requests.map((url) => url.searchParams.get('page')).sort()).toEqual(['1', '2', '3']);
    });

    it('should name the chapters after their number, and mark the locked ones', async () => {
        createSite((url) =>
            url.pathname === '/api/series/comic/a'
                ? json({
                      slug: 'a',
                      title: 'A',
                      units: [
                          { slug: 'chapter-2', number: '2.00', is_locked: true },
                          { slug: 'chapter-1-5', number: '1.50', is_locked: false },
                          { slug: 'extra', number: null, title: 'Extra' },
                      ],
                  })
                : undefined,
        );
        const connector = createConnector();

        expect(await connector._getChapters({ id: 'a' })).toEqual([
            { id: 'chapter-2', title: '🔒 Chapter 2' },
            { id: 'chapter-1-5', title: 'Chapter 1.5' },
            { id: 'extra', title: 'Extra' },
        ]);
    });

    it('should ask for the pages on Blogger in their full size, and keep the others as they are', async () => {
        createSite((url) =>
            url.pathname === '/api/series/comic/a/chapter/chapter-1'
                ? json({
                      chapter: {
                          is_scrambled: null,
                          pages: [
                              { image_url: `${BLOGGER}/s1600/001.png` },
                              { image_url: 'http://mcdn.dbms.my.id/comic/a/s1600/02.webp' },
                          ],
                      },
                  })
                : undefined,
        );
        const connector = createConnector();

        const pages = await connector._getPages({
            id: 'chapter-1',
            title: 'Chapter 1',
            manga: { id: 'a' },
        });

        expect(pages).toEqual([
            `${BLOGGER}/s0/001.png`,
            'https://mcdn.dbms.my.id/comic/a/s1600/02.webp',
        ]);
    });

    it.each([
        [
            'an address with the size in its path',
            `${BLOGGER}/w1280-h720-rw/002.jpg`,
            `${BLOGGER}/s0/002.jpg`,
        ],
        [
            'an address with the size at its end',
            'https://lh3.googleusercontent.com/x=w800-h1200',
            'https://lh3.googleusercontent.com/x=s0',
        ],
        [
            'an address with a query after the size',
            'https://lh3.googleusercontent.com/x=s1600?a=1',
            'https://lh3.googleusercontent.com/x=s0?a=1',
        ],
        [
            'an image of Blogspot',
            'https://1.bp.blogspot.com/-a/b/s1600/3.jpg',
            'https://1.bp.blogspot.com/-a/b/s0/3.jpg',
        ],
        [
            'an image of another host',
            'https://cdn.test/s1600/4.jpg',
            'https://cdn.test/s1600/4.jpg',
        ],
    ])('should ask for the full size of %s', (_, url, full) => {
        expect(SoulScans.fullResolution(url)).toBe(full);
    });

    it('should hand out a scrambled page with its key, and refuse a scrambled chapter without keys', async () => {
        let scrambled = [{ image_url: `${BLOGGER}/s1600/001.png`, scramble_data: '2x2:3,0,1,2' }];
        createSite((url) =>
            url.pathname.startsWith('/api/series/comic/a/chapter/')
                ? json({ chapter: { is_scrambled: true, pages: scrambled } })
                : undefined,
        );
        const connector = createConnector();
        const chapter = { id: 'chapter-1', title: 'Chapter 1', manga: { id: 'a' } };

        const [page] = await connector._getPages(chapter);
        expect(payloadOf(page)).toEqual({ url: `${BLOGGER}/s0/001.png`, scramble: '2x2:3,0,1,2' });

        scrambled = [{ image_url: `${BLOGGER}/s1600/001.png`, scramble_data: null }];
        await expect(connector._getPages(chapter)).rejects.toThrow(
            'The images of this chapter are scrambled without the key of the site.',
        );
    });

    it.each([
        [{ rate_limited: true }, 'Soul Scans limits the requests, try again later.'],
        [{ is_locked: true }, '"Chapter 9" is locked on Soul Scans.'],
        [{ password_required: true }, '"Chapter 9" is locked on Soul Scans.'],
        [{ login_required: true }, '"Chapter 9" needs a login on Soul Scans.'],
    ])('should say why a chapter has no pages: %j', async (flags, message) => {
        createSite(() => json({ chapter: { ...flags, pages: [] } }));
        await expect(
            createConnector()._getPages({
                id: 'chapter-9',
                title: 'Chapter 9',
                manga: { id: 'a' },
            }),
        ).rejects.toThrow(message);
    });

    it('should read the key of a scrambled page, and no key that does not fit its tiles', () => {
        expect(SoulScans.parseScrambleKey('3x2:5,4,3,2,1,0')).toEqual({
            cols: 3,
            rows: 2,
            order: [5, 4, 3, 2, 1, 0],
        });
        for (const data of ['2x2:0,1,2', '0x1:0', 'x2:0,1', '2x1:a,b', '', undefined, null]) {
            expect(SoulScans.parseScrambleKey(data)).toBeNull();
        }
    });

    it('should put the tiles of a scrambled page in their place and give a WebP, and leave another page alone', async () => {
        createSite(
            () =>
                new Response(new Uint8Array([1, 2, 3]), {
                    headers: { 'content-type': 'image/png' },
                }),
        );
        const drawn = [];
        vi.stubGlobal(
            'createImageBitmap',
            vi.fn(async () => ({ width: 801, height: 1200 })),
        );
        let output;
        vi.stubGlobal(
            'OffscreenCanvas',
            class {
                constructor(width, height) {
                    this.size = [width, height];
                    output = this;
                }
                getContext() {
                    return { drawImage: (...args) => drawn.push(args.slice(1)) };
                }
                async convertToBlob(options) {
                    this.options = options;
                    return new Blob([new Uint8Array([82, 73, 70, 70])], { type: options.type });
                }
            },
        );
        const connector = createConnector();

        const image = await connector._handleConnectorURI({
            url: `${BLOGGER}/s0/001.png`,
            scramble: '2x2:3,0,1,2',
        });

        expect(image.mimeType).toBe('image/webp');
        expect(output.size).toEqual([800, 1200]);
        expect(output.options).toEqual({ type: 'image/webp', quality: 1 });
        // the tile at place 0 goes to place 3, the one at place 1 to place 0, ...
        expect(drawn).toEqual([
            [0, 0, 400, 600, 400, 600, 400, 600],
            [400, 0, 400, 600, 0, 0, 400, 600],
            [0, 600, 400, 600, 400, 0, 400, 600],
            [400, 600, 400, 600, 0, 600, 400, 600],
        ]);

        const plain = await connector._handleConnectorURI({ url: 'https://cdn.test/1.png' });
        expect([plain.mimeType, Array.from(plain.data)]).toEqual(['image/png', [1, 2, 3]]);
    });

    it('should say that a page is not there', async () => {
        createSite(() => undefined);
        await expect(
            createConnector()._handleConnectorURI({ url: 'https://cdn.test/missing.png' }),
        ).rejects.toThrow('(status: 404)');
    });

    it('should take a series from its link, of the series or of a chapter, on the new domain and the earlier ones', async () => {
        createSite((url) =>
            url.href === 'https://s2.soulscans.fit/api/series/comic/a'
                ? json({ slug: 'a', title: ' A Comic ', units: [] })
                : undefined,
        );
        const connector = createConnector();

        for (const link of [
            'https://s2.soulscans.fit/comic/a',
            'https://s2.soulscans.fit/comic/a/chapter/chapter-1',
            'https://v1.soulscans.asia/comic/a',
        ]) {
            const uri = new URL(link);
            expect(connector.canHandleURI(uri)).toBe(true);
            const manga = await connector._getMangaFromURI(uri);
            expect([manga.id, manga.title]).toEqual(['a', 'A Comic']);
        }
        expect(connector.canHandleURI(new URL('https://example.com/comic/a'))).toBe(false);
    });

    it('should follow the domain of the settings, for the API and the links', async () => {
        const requests = createSite(() => json({ data: [], meta: {} }));
        const connector = createConnector();
        connector.config.url.value = 'https://s3.soulscans.example/ ';

        await connector._getMangas();

        expect(requests[0].origin).toBe('https://s3.soulscans.example');
        expect(connector.canHandleURI(new URL('https://s3.soulscans.example/comic/a'))).toBe(true);
    });
});

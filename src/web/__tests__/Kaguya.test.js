// Kaguya ID (01.kaguya.re): the list and the comics come from the API of the site (tsuki.kaguya.re). The pages of a chapter
// come from the reader of the site, which runs in a window (here a page with React fibers and a cache of React Query of
// its own), and the site hands on the images, scrambled into tiles when the page has a seed. The answers here have the
// shape that the site gave on 2026-12-06; the scrambled tiles were checked against the WebAssembly of the reader that day.

const nodeCrypto = require('node:crypto');

let Kaguya = null;
let K = null;

beforeAll(async () => {
    K = await import('../mjs/connectors/Kaguya.mjs');
    Kaguya = K.default;
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete globalThis.Engine;
});

const API = 'https://tsuki.kaguya.re/api/v1';

const json = (value, status = 200) =>
    new Response(JSON.stringify(value), {
        status,
        headers: { 'content-type': 'application/json' },
    });

/**
 * The site and its API: `routes` answers a path with its query, every request is kept with its headers.
 */
function createSite(routes) {
    const requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            const url = new URL(request.url);
            requests.push({ url: request.url, headers: request.headers });
            const route =
                routes[url.host + url.pathname + url.search] || routes[url.host + url.pathname];
            return route ? route(url) : json({ success: false, message: 'Not found' }, 404);
        }),
    );
    return requests;
}

/**
 * The page of a chapter as the script of the window sees it: the cache of the reader (`data` for the chapter `chapterId`,
 * or the error of its request), the ticket of the reader in the flight data, and the widgets of a check on the page.
 * `set` changes what the page shows.
 */
function createPage(view = {}) {
    const page = { view };
    page.set = (next) => {
        page.view = next;
    };
    const widget = { getBoundingClientRect: () => ({ height: 65 }), parentElement: null };
    const client = {
        getQueryData: ([name, id]) =>
            name === 'chapter-pages' && id === (page.view.chapterId || 'ch-47')
                ? page.view.data
                : undefined,
        getQueryState: () =>
            page.view.queryError
                ? { status: 'error', error: new Error(page.view.queryError) }
                : { status: 'pending' },
    };
    page.document = {
        get body() {
            if (page.view.react === false) {
                return {};
            }
            const reader = { memoizedProps: { className: 'reader' }, memoizedState: null };
            const provider = { memoizedProps: { client }, child: reader };
            const root = { memoizedProps: {}, child: provider };
            reader.return = provider;
            provider.return = root;
            return { __reactFiber$k1: reader };
        },
        get scripts() {
            return (page.view.flight || []).map((textContent) => ({ textContent }));
        },
        querySelectorAll(selector) {
            const shown = page.view.widgets || [];
            return shown.some((name) => selector.includes(name)) ? [widget] : [];
        },
    };
    return page;
}

function createConnector(pages = []) {
    const listeners = {};
    const windows = [...pages];
    const fetchUI = vi.fn(async (request, script) => {
        const page = windows.shift();
        if (!page) {
            throw new Error('no window was expected');
        }
        vi.stubGlobal('document', page.document);
        return (0, eval)(script);
    });
    globalThis.Engine = {
        Settings: {
            addEventListener: vi.fn((name, listener) => (listeners[name] = listener)),
            save: vi.fn(),
        },
        Storage: { sanatizePath: (title) => title },
        Request: { fetchUI },
    };
    // a new manga tells the page about its status
    vi.stubGlobal('document', { dispatchEvent: vi.fn() });
    vi.stubGlobal('EventListener', { onMangaStatusChanged: 'onMangaStatusChanged' });
    const connector = new Kaguya();
    // the page of the chapter tells the document about a new manga as well
    return { connector, listeners, fetchUI };
}

const comic = (slug, title) => ({ id: `id-${slug}`, slug, title, type: 'MANHWA', isAdult: true });

const chapterOf = (id, title) => ({ id, title, manga: { id: 'i-want-to-work-quietly' } });

const CHAPTER_PAGE = 'https://01.kaguya.re/comic/i-want-to-work-quietly/chapter/ch-47';

const payloadOf = (uri) =>
    JSON.parse(Buffer.from(new URL(uri).searchParams.get('payload'), 'base64').toString());

// a token of the site: base64url of `{"s": <the file>, "e": <expiry>}` and a signature
const tokenOf = (file) =>
    `${Buffer.from(JSON.stringify({ s: file, e: 1792195200 })).toString('base64url')}.c2ln`;

const manifest = (pages, extra = {}) => ({ locked: false, pages, ...extra });

const pageOf = (order, extra = {}) => ({
    id: `p${order}`,
    order,
    mode: 'r2',
    width: 720,
    height: 3311,
    token: tokenOf(`chapters/ch-47/${order}.webp`),
    ...extra,
});

// the seed of a page as the site encrypts it: hex "iv.ciphertext.tag", AES-GCM keyed on "<ticket>:<chapter>"
function encryptSeed(seed, ticket, chapterId) {
    const key = nodeCrypto.createHash('sha256').update(`${ticket}:${chapterId}`).digest();
    const iv = nodeCrypto.randomBytes(12);
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(seed, 'utf8'), cipher.final()]);
    return [iv, ciphertext, cipher.getAuthTag()].map((part) => part.toString('hex')).join('.');
}

// each pixel holds its own index (RGB), the alpha is opaque
function picture(width, height) {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        pixels.set([i >> 16, (i >> 8) & 255, i & 255, 255], i * 4);
    }
    return pixels;
}

const COMIC = {
    success: true,
    data: {
        id: 'cmr570gfnm09rig8yuk0bd3f9',
        slug: 'i-want-to-work-quietly',
        title: ' I Want To Work Quietly',
        chapters: [
            { id: 'ch-48', number: '48', title: null, isLocked: true },
            { id: 'ch-47', number: '47', title: null, isLocked: false },
            { id: 'ch-1', number: '1', title: ' The Beginning ', isLocked: false },
        ],
    },
};

describe('Kaguya', () => {
    it('should take every page of the list from the API in A-Z order, with trimmed titles', async () => {
        const requests = createSite({
            'tsuki.kaguya.re/api/v1/comics?limit=100&page=1&sort=az': () =>
                json({
                    success: true,
                    data: {
                        data: [comic('a-comic', ' A Comic'), comic('b-comic', 'B Comic ')],
                        meta: { total: 3, page: 1, limit: 100, totalPages: 2 },
                    },
                }),
            'tsuki.kaguya.re/api/v1/comics?limit=100&page=2&sort=az': () =>
                json({
                    success: true,
                    data: {
                        data: [comic('c-comic', 'C Comic')],
                        meta: { total: 3, page: 2, limit: 100, totalPages: 2 },
                    },
                }),
        });
        const { connector } = createConnector();

        const mangas = await connector._getMangas();

        expect(mangas).toEqual([
            { id: 'a-comic', title: 'A Comic' },
            { id: 'b-comic', title: 'B Comic' },
            { id: 'c-comic', title: 'C Comic' },
        ]);
        expect(requests).toHaveLength(2);
        expect(requests[0].headers.get('x-referer')).toBe('https://01.kaguya.re/');
        expect(requests[0].headers.get('x-origin')).toBe('https://01.kaguya.re');
    });

    it('should give the date of the last update of a comic, for the order of the list', async () => {
        createSite({
            'tsuki.kaguya.re/api/v1/comics?limit=100&page=1&sort=az': () =>
                json({
                    success: true,
                    data: {
                        data: [
                            {
                                ...comic('a-comic', 'A Comic'),
                                updatedAt: '2026-11-23T11:18:43.645Z',
                            },
                            { ...comic('b-comic', 'B Comic'), updatedAt: null },
                        ],
                        meta: { total: 2, page: 1, limit: 100, totalPages: 1 },
                    },
                }),
        });
        const { connector } = createConnector();

        const mangas = await connector._getMangas();

        expect(mangas.map((manga) => manga.updated)).toEqual([
            Date.UTC(2026, 10, 23, 11, 18, 43, 645),
            undefined,
        ]);
    });

    it('should name the chapters after their number and title, and mark the ones for premium members', async () => {
        createSite({ 'tsuki.kaguya.re/api/v1/comics/i-want-to-work-quietly': () => json(COMIC) });
        const { connector } = createConnector();

        const chapters = await connector._getChapters({ id: 'i-want-to-work-quietly' });

        expect(chapters).toEqual([
            { id: 'ch-48', title: 'Chapter 48 [Premium]', language: '' },
            { id: 'ch-47', title: 'Chapter 47', language: '' },
            { id: 'ch-1', title: 'Chapter 1 - The Beginning', language: '' },
        ]);
    });

    describe('the pages of a chapter', () => {
        it('should read the manifest of the chapter from the reader of its page, in a hidden window', async () => {
            const { connector, fetchUI } = createConnector([
                createPage({ data: manifest([pageOf(1), pageOf(0)]) }),
            ]);

            const pages = await connector._getPages(chapterOf('ch-47', 'Chapter 47'));

            // in their order, as images that the site hands on
            expect(pages.map(payloadOf)).toEqual(
                [0, 1].map((order) => ({
                    url: `https://01.kaguya.re/api/reader/media?token=${encodeURIComponent(tokenOf(`chapters/ch-47/${order}.webp`))}`,
                    referer: CHAPTER_PAGE,
                })),
            );
            expect(fetchUI).toHaveBeenCalledTimes(1);
            const [request, , timeout, images, preferences] = fetchUI.mock.calls[0];
            expect(request.url).toBe(CHAPTER_PAGE);
            expect([timeout, images, preferences]).toEqual([90000, false, undefined]);
        });

        it('should decrypt the seed of a scrambled page with the ticket of the reader, and take other seeds as they are', async () => {
            const ticket = '1796549393.e6820555.e87b083a';
            const uuid = '9f0c1e2d-1a2b-4c3d-8e4f-5a6b7c8d9e0f';
            const { connector } = createConnector([
                createPage({
                    flight: [`self.__next_f.push([1,"{\"readerTicket\":\"${ticket}\"}"])`],
                    data: manifest([
                        pageOf(0, { scrambleSeed: encryptSeed('v2:secret', ticket, 'ch-47') }),
                        pageOf(1, { scrambleSeed: uuid }),
                        pageOf(2),
                    ]),
                }),
            ]);

            const pages = await connector._getPages(chapterOf('ch-47', 'Chapter 47'));

            expect(pages.map((uri) => payloadOf(uri).seed)).toEqual(['v2:secret', uuid, undefined]);
        });

        it('should take the ticket that the manifest brings before the one of the page', async () => {
            const { connector } = createConnector([
                createPage({
                    flight: ['"readerTicket":"of-the-page"'],
                    data: manifest(
                        [
                            pageOf(0, {
                                scrambleSeed: encryptSeed('abc', 'of-the-manifest', 'ch-47'),
                            }),
                        ],
                        { readerTicket: 'of-the-manifest' },
                    ),
                }),
            ]);
            const [page] = await connector._getPages(chapterOf('ch-47', 'Chapter 47'));
            expect(payloadOf(page).seed).toBe('abc');
        });

        it('should refuse the placeholder pages that the site hands out to a request that is not one of its reader', async () => {
            const { connector } = createConnector([
                createPage({ data: manifest([pageOf(0, { id: 'dummy_0' })]) }),
                createPage({
                    data: manifest([pageOf(0, { token: tokenOf('dummy/honeypot.webp') })]),
                }),
            ]);
            for (let run = 0; run < 2; run++) {
                await expect(connector._getPages(chapterOf('ch-47', 'Chapter 47'))).rejects.toThrow(
                    'Kaguya handed out placeholder pages instead of "Chapter 47"',
                );
            }
        });

        it.each([
            [
                'a locked chapter',
                { data: manifest([], { locked: true }) },
                '"Chapter 48" is for the premium members of Kaguya only.',
            ],
            [
                'an access that the site suspended',
                {
                    data: manifest([], {
                        locked: true,
                        accessBanned: true,
                        banReason: 'Terlalu banyak permintaan',
                    }),
                },
                'Kaguya suspended the access of this IP address or device: Terlalu banyak permintaan',
            ],
            [
                'a request of the reader that failed',
                { queryError: 'Failed to load chapter pages' },
                'Failed to receive the pages of "Chapter 48": Failed to load chapter pages',
            ],
        ])('should say why there are no pages for %s', async (_, view, message) => {
            const { connector } = createConnector([createPage({ chapterId: 'ch-48', ...view })]);
            await expect(connector._getPages(chapterOf('ch-48', 'Chapter 48'))).rejects.toThrow(
                message,
            );
        });

        it('should load the page again in a window that is shown, with images, when the check of the site stays', async () => {
            vi.useFakeTimers();
            const shown = createPage({ widgets: ['cf-turnstile-response'] });
            const { connector, fetchUI } = createConnector([
                createPage({ widgets: ['challenges.cloudflare.com'] }),
                shown,
            ]);
            // the visitor does the check in the window that is shown
            setTimeout(() => shown.set({ data: manifest([pageOf(0)]) }), 20000);
            const pages = connector._getPages(chapterOf('ch-47', 'Chapter 47'));
            await vi.advanceTimersByTimeAsync(5000);
            expect(fetchUI).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(20000);
            expect(await pages).toHaveLength(1);
            const [, , timeout, images, preferences] = fetchUI.mock.calls[1];
            expect([timeout, images, preferences]).toEqual([210000, true, { show: true }]);
            vi.useRealTimers();
        });

        it('should say that the reader did not load the chapter when it shows nothing in a minute', async () => {
            vi.useFakeTimers();
            const { connector } = createConnector([createPage({ react: false })]);
            const pages = connector._getPages(chapterOf('ch-47', 'Chapter 47'));
            const failure = expect(pages).rejects.toThrow(
                'The reader of Kaguya did not load "Chapter 47"',
            );
            await vi.advanceTimersByTimeAsync(61000);
            await failure;
            vi.useRealTimers();
        });

        it('should read one chapter after the other', async () => {
            const order = [];
            const { connector, fetchUI } = createConnector();
            let release;
            fetchUI
                .mockImplementationOnce(async (request) => {
                    order.push(`open ${request.url}`);
                    await new Promise((resolve) => {
                        release = resolve;
                    });
                    order.push('close');
                    return { pages: [] };
                })
                .mockImplementationOnce(async (request) => {
                    order.push(`open ${request.url}`);
                    return { pages: [] };
                });
            const first = connector._getPages(chapterOf('ch-1', 'Chapter 1'));
            const second = connector._getPages(chapterOf('ch-2', 'Chapter 2'));
            await vi.waitFor(() => expect(release).toBeTypeOf('function'));
            expect(order).toHaveLength(1);
            release();
            await Promise.all([first, second]);
            expect(order).toEqual([
                'open https://01.kaguya.re/comic/i-want-to-work-quietly/chapter/ch-1',
                'close',
                'open https://01.kaguya.re/comic/i-want-to-work-quietly/chapter/ch-2',
            ]);
        });
    });

    describe('the images', () => {
        it('should ask for an image as the image of the reader does, which the firewall of the site lets through', async () => {
            const requests = createSite({
                '01.kaguya.re/api/reader/media': () =>
                    new Response(new Uint8Array([82, 73, 70, 70]), {
                        headers: { 'content-type': 'image/webp' },
                    }),
            });
            const { connector } = createConnector();

            const image = await connector._handleConnectorURI({
                url: 'https://01.kaguya.re/api/reader/media?token=abc',
                referer: CHAPTER_PAGE,
            });

            expect([image.mimeType, Array.from(image.data)]).toEqual([
                'image/webp',
                [82, 73, 70, 70],
            ]);
            const { headers } = requests[0];
            expect(headers.get('x-referer')).toBe(CHAPTER_PAGE);
            expect(headers.get('x-sec-fetch-site')).toBe('same-origin');
            expect(headers.get('x-sec-fetch-dest')).toBe('image');
            expect(headers.get('x-sec-fetch-mode')).toBe('cors');
            expect(headers.get('accept')).toMatch(/^image\/avif/);
        });

        it('should say that an image was refused', async () => {
            createSite({
                '01.kaguya.re/api/reader/media': () =>
                    new Response('Attention Required!', { status: 403, statusText: 'Forbidden' }),
            });
            const { connector } = createConnector();
            await expect(
                connector._handleConnectorURI({
                    url: 'https://01.kaguya.re/api/reader/media?token=abc',
                    referer: CHAPTER_PAGE,
                }),
            ).rejects.toThrow('(status: 403) - Forbidden');
        });

        it('should put the tiles of a scrambled page in their place and give a WebP', async () => {
            createSite({
                '01.kaguya.re/api/reader/media': () =>
                    new Response(new Uint8Array([1]), {
                        headers: { 'content-type': 'image/webp' },
                    }),
            });
            const source = picture(4, 8);
            let output;
            vi.stubGlobal(
                'createImageBitmap',
                vi.fn(async () => ({ width: 4, height: 8 })),
            );
            vi.stubGlobal(
                'ImageData',
                class {
                    constructor(data, width, height) {
                        Object.assign(this, { data, width, height });
                    }
                },
            );
            vi.stubGlobal(
                'OffscreenCanvas',
                class {
                    constructor(width, height) {
                        this.size = [width, height];
                    }
                    getContext() {
                        return {
                            drawImage: () => undefined,
                            getImageData: () => ({ data: source }),
                            putImageData: (data) => (output = data),
                        };
                    }
                    async convertToBlob(options) {
                        return new Blob([new Uint8Array([82, 73, 70, 70])], { type: options.type });
                    }
                },
            );
            const { connector } = createConnector();

            const image = await connector._handleConnectorURI({
                url: 'https://01.kaguya.re/api/reader/media?token=abc',
                referer: CHAPTER_PAGE,
                seed: 'v2:abc',
            });

            expect(image.mimeType).toBe('image/webp');
            expect([output.width, output.height]).toEqual([4, 8]);
            expect(Array.from(output.data)).toEqual(
                Array.from(K.descramble(source, 4, 8, 'v2:abc')),
            );
        });
    });

    describe('the tiles of a scrambled page', () => {
        // what the WebAssembly of the reader (descrambleBuffer) made of `picture` on 2026-12-06
        it.each([
            [
                '3f2a9c',
                400,
                1000,
                '5865d2f18e5eea808fbee3e2c986c9f01c4fdff88551cb55982d6e8062a4e8e8',
            ],
            [
                'v2:9b1d0c7e',
                690,
                1500,
                'ac06460c4b4f931fc3802934850806f0bd3274b3d7a106ac7413e38f511f5f49',
            ],
            // "v2:" alone is too short for the second version
            ['v2:', 350, 1000, '733f56ab9ffb5cd249c28b51a5e6831f80c02ffdf74d6864b7c91940650769d5'],
            // the right and the bottom that the grid does not cover stay where they are
            [
                'c0ffee',
                801,
                1203,
                '1ff167daa69717b1a220c7e2813e096dda17d0b4750495df8f5a49a6f4aa00b9',
            ],
        ])(
            'should put the tiles of seed %j (%i x %i) where the reader puts them',
            (seed, width, height, sha256) => {
                const result = K.descramble(picture(width, height), width, height, seed);
                expect(nodeCrypto.createHash('sha256').update(result).digest('hex')).toBe(sha256);
            },
        );

        it('should take the tile of each place from where the first version shuffled it', () => {
            // 400 x 1000: two columns and four rows of 200 x 250
            const result = K.descramble(picture(400, 1000), 400, 1000, '3f2a9c');
            const from = [];
            for (let to = 0; to < 8; to++) {
                const offset = ((to >> 1) * 250 * 400 + (to & 1) * 200) * 4;
                const index =
                    (result[offset] << 16) | (result[offset + 1] << 8) | result[offset + 2];
                from.push(Math.floor(index / 400 / 250) * 2 + Math.floor((index % 400) / 200));
            }
            expect(from).toEqual([6, 5, 1, 0, 7, 4, 3, 2]);
        });
    });

    it('should take a comic from the link of the comic or of one of its chapters', async () => {
        createSite({ 'tsuki.kaguya.re/api/v1/comics/i-want-to-work-quietly': () => json(COMIC) });
        const { connector } = createConnector();

        for (const link of [
            'https://01.kaguya.re/comic/i-want-to-work-quietly',
            'https://01.kaguya.re/comic/i-want-to-work-quietly/chapter/ch-47',
        ]) {
            const manga = await connector._getMangaFromURI(new URL(link));
            expect([manga.id, manga.title]).toEqual([
                'i-want-to-work-quietly',
                'I Want To Work Quietly',
            ]);
        }
        await expect(
            connector._getMangaFromURI(new URL('https://01.kaguya.re/comics')),
        ).rejects.toThrow('This is no link of a comic of Kaguya');
    });

    it('should follow the domain of the settings, and still take the links of the earlier domains', async () => {
        const { connector, listeners, fetchUI } = createConnector([
            createPage({ data: manifest([pageOf(0)]) }),
        ]);

        connector.config.url.value = 'https://kaguya.example/ ';
        listeners.saved();
        const [page] = await connector._getPages(chapterOf('ch-47', 'Chapter 47'));

        expect(fetchUI.mock.calls[0][0].url).toBe(
            'https://kaguya.example/comic/i-want-to-work-quietly/chapter/ch-47',
        );
        expect(fetchUI.mock.calls[0][0].headers.get('x-origin')).toBe('https://kaguya.example');
        expect(payloadOf(page).url).toMatch(
            /^https:\/\/kaguya\.example\/api\/reader\/media\?token=/,
        );
        expect(connector.canHandleURI(new URL('https://kaguya.example/comic/a'))).toBe(true);
        expect(connector.canHandleURI(new URL('https://02.kaguya.pro/comic/a'))).toBe(true);
        expect(connector.canHandleURI(new URL('https://01.kaguya.re/comic/a'))).toBe(true);
        expect(connector.canHandleURI(new URL('https://example.com/comic/a'))).toBe(false);
    });
});

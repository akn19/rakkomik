// @vitest-environment happy-dom
// Websites that ran the MangaThemesia theme (the Mangastream template), as their upstreams read them on 2026-12-12: the
// template (the images of a chapter from its page or from the script of its reader, the directory when the list on one
// page is gone, the entries of the chapters of the theme), and the websites that left the theme for their own API or for
// another theme (Asura Scans, Flame Comics, Drake Scans, Rawkuma, ManhwaX, Sky Mangas, ShadowMangas, Tempest Scans). The
// answers have the formats that Keiyoushi and HaruNeko read; the pages go through fetchDOM as in the application, where
// every `img` becomes a `source`.

let EventListeners = null;
let requests = null;

beforeAll(async () => {
    EventListeners = (await import('../mjs/engine/Enums.mjs')).default.EventListener;
});

beforeEach(() => {
    globalThis.Engine = {
        Settings: {
            save: vi.fn(),
            addEventListener: vi.fn(),
            recompressionFormat: { value: 'image/jpeg' },
            recompressionQuality: { value: 90 },
        },
        Storage: { sanatizePath: (path) => path },
    };
    // the names of the events that a manga announces on the document
    vi.stubGlobal('EventListener', EventListeners);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete globalThis.Engine;
});

const load = async (name) => (await import(`../mjs/connectors/${name}.mjs`)).default;

const html = (body, status = 200) =>
    new Response(`<html><head><title>Site</title></head><body>${body}</body></html>`, {
        status,
        headers: { 'content-type': 'text/html; charset=utf-8' },
    });

const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
        status,
        headers: { 'content-type': 'application/json' },
    });

// the website: `answer(url, request)` gives a Response, or the body of a page
function site(answer) {
    requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            requests.push(request);
            const answered = await answer(new URL(request.url), request);
            return answered instanceof Response ? answered : html(answered || '');
        }),
    );
}

// the payload of a link of a connector (createConnectorURI)
const payloadOf = (uri) => JSON.parse(atob(new URL(uri).searchParams.get('payload')));

describe('the Mangastream template', () => {
    it('should take the images of the reader from the page, lazy ones and those of the image CDN of WordPress', async () => {
        const ToomTam = await load('ToomTam');
        site(
            () => `<div id="readerarea">
                <img src="data:image/svg+xml;base64,AA" data-lazy-src="https://cdn.test/1.jpg">
                <img src="https://i0.wp.com/toomtam-manga.com/2.jpg"><img></div>`,
        );
        expect(await new ToomTam()._getPages({ id: '/x-chapter-1/' })).toEqual([
            'https://cdn.test/1.jpg',
            'https://toomtam-manga.com/2.jpg',
        ]);
        expect(requests.map((request) => request.url)).toEqual([
            'https://toomtam-manga.com/x-chapter-1/',
        ]);
    });

    it('should take the images of the script of the reader when the reader is empty, in the page or base64 encoded', async () => {
        const ToomTam = await load('ToomTam');
        site(
            () =>
                '<div id="readerarea"></div><script>ts_reader.run({"post_id":1,"sources":[{"source":"Server 1","images":["https:\\/\\/cdn.test\\/1.jpg","https:\\/\\/cdn.test\\/2.jpg"]}]});</script>',
        );
        expect(await new ToomTam()._getPages({ id: '/x-chapter-1/' })).toEqual([
            'https://cdn.test/1.jpg',
            'https://cdn.test/2.jpg',
        ]);
        const encoded = btoa('ts_reader.run({"sources":[{"images":["https://cdn.test/a.jpg"]}]});');
        site(() => `<script src="data:text/javascript;base64,${encoded}"></script>`);
        expect(await new ToomTam()._getPages({ id: '/x-chapter-1/' })).toEqual([
            'https://cdn.test/a.jpg',
        ]);
    });

    it('should run the reader in a window only when the page has neither', async () => {
        const ToomTam = await load('ToomTam');
        globalThis.Engine.Request = { fetchUI: vi.fn(async () => ['https://cdn.test/w.jpg', '']) };
        site(() => '<div id="readerarea"></div>');
        expect(await new ToomTam()._getPages({ id: '/x-chapter-1/' })).toEqual([
            'https://cdn.test/w.jpg',
        ]);
        expect(globalThis.Engine.Request.fetchUI).toHaveBeenCalledTimes(1);
    });

    it('should read the directory when the list on one page is not found', async () => {
        const ToomTam = await load('ToomTam');
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        site((url) => {
            if (url.pathname === '/manga/list-mode/') {
                return new Response('Not Found', {
                    status: 404,
                    headers: { 'content-type': 'text/plain' },
                });
            }
            return `<div class="listupd"><div class="bs"><div class="bsx"><a href="https://toomtam-manga.com/manga/a/" title="A"></a></div></div></div>`;
        });
        expect(await new ToomTam()._getMangas()).toEqual([{ id: '/manga/a/', title: 'A' }]);
        expect(new URL(requests[1].url).search).toBe('?page=1&order=title');
    });

    it('should read the entries of the chapters of the theme when the default list is missing', async () => {
        const ToomTam = await load('ToomTam');
        site(
            () => `<div class="bxcl"><ul>
                <li><div class="lch"><a href="https://toomtam-manga.com/x-2/">X  Chapter 2</a></div><a href="https://dl.test/2">DL</a></li>
                <li><div class="lch"><a href="https://toomtam-manga.com/x-1/">X Chapter 1</a></div></li></ul></div>`,
        );
        expect(await new ToomTam()._getChapters({ id: '/manga/x/', title: 'X' })).toEqual([
            { id: '/x-2/', title: 'Chapter 2' },
            { id: '/x-1/', title: 'Chapter 1' },
        ]);
    });

    it('should name a chapter by its link when it has no number', async () => {
        const ToomTam = await load('ToomTam');
        site(
            () =>
                '<div id="chapterlist"><ul><li><div class="eph-num"><a href="https://toomtam-manga.com/x-1/">Special</a></div></li></ul></div>',
        );
        expect(await new ToomTam()._getChapters({ id: '/manga/x/', title: 'X' })).toEqual([
            { id: '/x-1/', title: 'Special' },
        ]);
    });

    it('should lead a chapter to its manga, whose title is the one of the theme', async () => {
        const ToomTam = await load('ToomTam');
        site((url) =>
            url.pathname === '/x-chapter-1/'
                ? '<div class="allc">All chapters are in <a href="https://toomtam-manga.com/manga/x/">X</a></div>'
                : '<div class="bigcontent"><h1 class="entry-title">X Title</h1></div>',
        );
        const manga = await new ToomTam()._getMangaFromURI(
            new URL('https://toomtam-manga.com/x-chapter-1/'),
        );
        expect([manga.id, manga.title]).toEqual(['/manga/x/', 'X Title']);
    });

    it('should leave out the chapters of the members of Summertoon, and the credits of Rackus', async () => {
        const Summertoon = await load('Summertoon');
        site(() => '<div id="readerarea"><div class="wmcp-paywall-wrapper">Giriş yap</div></div>');
        await expect(new Summertoon()._getPages({ id: '/x-1/' })).rejects.toThrow(/members/);
        const PMScans = await load('PMScans');
        site(
            () =>
                '<div id="readerarea"><img src="https://cdn.test/00-FL-creds.webp"><img src="https://cdn.test/01.webp"><img src="https://cdn.test/Z-END-CREDITS-2.webp"></div>',
        );
        expect(await new PMScans()._getPages({ id: '/x-1/' })).toEqual([
            'https://cdn.test/01.webp',
        ]);
    });
});

describe('Asura Scans', () => {
    // the props of an Astro component: every value has its type (0, 1 for an array)
    const astro = (props) =>
        `<astro-island props="${JSON.stringify(props).replace(/"/g, '&quot;')}"></astro-island>`;

    it('should read the series of the API page by page', async () => {
        const AsuraScans = await load('AsuraScans');
        site((url) => {
            const offset = Number(url.searchParams.get('offset'));
            return offset === 0
                ? json({ data: [{ slug: 'solo', title: 'Solo ' }], meta: { has_more: true } })
                : json({ data: [{ slug: 'two', title: 'Two' }], meta: { has_more: false } });
        });
        const connector = new AsuraScans();
        connector.wait = vi.fn(async () => undefined);
        expect(await connector._getMangas()).toEqual([
            { id: '/comics/solo', title: 'Solo' },
            { id: '/comics/two', title: 'Two' },
        ]);
        expect(requests.map((request) => request.url)).toEqual([
            'https://api.asurascans.com/api/series?offset=0&limit=20',
            'https://api.asurascans.com/api/series?offset=20&limit=20',
        ]);
    });

    it('should take the chapters of the props of the page, without the premium ones', async () => {
        const AsuraScans = await load('AsuraScans');
        site(() =>
            astro({
                chapters: [
                    1,
                    [
                        [0, { number: [0, 2], title: [0, 'Two'], series_slug: [0, 'solo'] }],
                        [0, { number: [0, 1.5], title: [0, null], series_slug: [0, 'solo'] }],
                        [0, { number: [0, 3], is_premium: [0, true], series_slug: [0, 'solo'] }],
                    ],
                ],
            }),
        );
        expect(await new AsuraScans()._getChapters({ id: '/manga/123-solo/' })).toEqual([
            { id: '/comics/solo/chapter/2', title: 'Chapter 2 - Two' },
            { id: '/comics/solo/chapter/1.5', title: 'Chapter 1.5' },
        ]);
        // an id of the former website goes to the page of the slug
        expect(requests[0].url).toBe('https://asurascans.com/comics/solo');
    });

    it('should put the tiles of a shuffled page back in place', async () => {
        const AsuraScans = await load('AsuraScans');
        site(() =>
            astro({
                pages: [
                    1,
                    [
                        [0, { url: [0, 'https://cdn.test/1.webp'] }],
                        [
                            0,
                            {
                                url: [0, 'https://cdn.test/2.webp'],
                                tiles: [
                                    1,
                                    [
                                        [0, 1],
                                        [0, 0],
                                    ],
                                ],
                                tile_cols: [0, 2],
                                tile_rows: [0, 1],
                            },
                        ],
                    ],
                ],
            }),
        );
        const pages = await new AsuraScans()._getPages({ id: '/comics/solo/chapter/2' });
        expect(pages[0]).toBe('https://cdn.test/1.webp');
        expect(payloadOf(pages[1])).toEqual({
            url: 'https://cdn.test/2.webp',
            tiles: [1, 0],
            columns: 2,
            rows: 1,
        });
    });
});

describe('Flame Comics', () => {
    it('should read the data of the pages of the current build, taken again when a route is not found', async () => {
        const FlameScansORG = await load('FlameScansORG');
        const builds = ['old', 'new'];
        site((url) => {
            if (url.pathname === '/') {
                return `<script id="__NEXT_DATA__" type="application/json">{"buildId":"${builds.shift()}"}</script>`;
            }
            if (url.pathname.startsWith('/_next/data/old/')) {
                return new Response('', { status: 404 });
            }
            const route = url.pathname.replace('/_next/data/new/', '');
            if (route === 'browse.json') {
                return json({ pageProps: { series: [{ series_id: 7, title: 'Seven' }] } });
            }
            if (route === 'series/7.json') {
                return json({
                    pageProps: {
                        series: { series_id: 7, title: 'Seven' },
                        chapters: [{ chapter: 2.0, title: 'End', series_id: 7, token: 'tk' }],
                    },
                });
            }
            return json({
                pageProps: {
                    chapter: {
                        release_date: 1700000000,
                        series_id: 7,
                        token: 'tk',
                        images: { 0: { name: '01.jpg' }, 1: { name: '02.jpg' } },
                    },
                },
            });
        });
        const connector = new FlameScansORG();
        expect(await connector._getMangas()).toEqual([{ id: '/series/7', title: 'Seven' }]);
        expect(await connector._getChapters({ id: '/series/7' })).toEqual([
            { id: '/series/7/tk', title: 'Chapter 2 - End' },
        ]);
        expect(await connector._getPages({ id: '/series/7/tk' })).toEqual([
            'https://cdn.flamecomics.xyz/uploads/images/series/7/tk/01.jpg?1700000000',
            'https://cdn.flamecomics.xyz/uploads/images/series/7/tk/02.jpg?1700000000',
        ]);
    });
});

describe('Drake Scans', () => {
    const flight = (rows) =>
        new Response(rows.join('\n') + '\n', { headers: { 'content-type': 'text/x-component' } });

    it('should take the chapters of the data of the page, with its references, without the bought ones', async () => {
        const DrakeScans = await load('DrakeScans');
        site((url, request) => {
            expect(request.headers.get('rsc')).toBe('1');
            expect(url.search).toBe('?sort=desc&_rsc');
            return flight([
                '0:["$","$L1",null,{"children":"$2"}]',
                '1:I["/chunk.js"]',
                '2:{"series":"$3","chapters":[{"id":"c1","number":1,"title":"Start","isLocked":false,"publishedAt":"$D2026-12-01T00:00:00.000Z"},{"id":"c2","number":2,"title":null,"isLocked":false},{"id":"c3","number":3,"isLocked":true}],"totalPages":1}',
                '3:{"id":"s","title":"Drake","type":"MANHWA","slug":"drake"}',
            ]);
        });
        expect(await new DrakeScans()._getChapters({ id: '/series/comic/drake' })).toEqual([
            { id: '/series/comic/drake/chapter/2', title: 'Chapter 2' },
            { id: '/series/comic/drake/chapter/1', title: 'Start' },
        ]);
    });

    it('should put the fragments of a page together, whose places are encrypted', async () => {
        const DrakeScans = await load('DrakeScans');
        const master = crypto.getRandomValues(new Uint8Array(32));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const hmac = await crypto.subtle.importKey(
            'raw',
            master,
            { name: 'HMAC', hash: 'SHA-256' },
            false,
            ['sign'],
        );
        const secret = await crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode('p2'));
        const aes = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt']);
        const layout = { w: 10, h: 20, fragments: [{ idx: 0, x: 0, y: 0, w: 10, h: 20 }] };
        const encrypted = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            aes,
            new TextEncoder().encode(JSON.stringify(layout)),
        );
        const base64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
        const pages = [
            { id: 'p1', imageUrl: '/img/1.webp', fragmentMap: null, fragments: [] },
            {
                id: 'p2',
                imageUrl: null,
                fragmentMap: base64(encrypted),
                fragmentMapIv: base64(iv),
                fragments: [{ fragmentIndex: 0, imageUrl: '/img/2-0.webp' }],
            },
        ];
        site((url) =>
            url.pathname === '/api/fragments/c2/key'
                ? json({ key: base64(master) })
                : flight([`5:{"chapter":{"id":"c2","pages":${JSON.stringify(pages)}}}`]),
        );
        const result = await new DrakeScans()._getPages({
            id: '/series/comic/drake/chapter/2',
            title: 'Chapter 2',
        });
        expect(result[0]).toBe('https://drakecomic.net/img/1.webp');
        expect(payloadOf(result[1])).toEqual({
            width: 10,
            height: 20,
            parts: [
                { url: 'https://drakecomic.net/img/2-0.webp', x: 0, y: 0, width: 10, height: 20 },
            ],
        });
    });
});

describe('Rawkuma', () => {
    it('should read the advanced search page by page, with the nonce of its form', async () => {
        const Rawkuma = await load('Rawkuma');
        const bodies = [];
        site(async (url, request) => {
            if (url.searchParams.get('action') === 'get_nonce') {
                return '<input type="hidden" name="search_nonce" value="n1">';
            }
            const form = new URLSearchParams(await request.text());
            bodies.push(form);
            const page = Number(form.get('page'));
            return page < 3
                ? `<div><a href="https://rawkuma.net/manga/m-${page}/"><img src="https://cdn.test/c.jpg" alt="M ${page}"></a></div>`
                : '<p>No results</p>';
        });
        expect(await new Rawkuma()._getMangas()).toEqual([
            { id: '/manga/m-1/', title: 'M 1' },
            { id: '/manga/m-2/', title: 'M 2' },
        ]);
        expect(bodies.map((form) => [form.get('nonce'), form.get('orderby')])).toEqual([
            ['n1', 'title'],
            ['n1', 'title'],
            ['n1', 'title'],
        ]);
    });

    it('should take the chapters of the id of the manga, and the images of a chapter', async () => {
        const Rawkuma = await load('Rawkuma');
        site((url) => {
            if (url.pathname === '/wp-json/wp/v2/manga') {
                expect(url.searchParams.get('slug[]')).toBe('jujutsu-kaisen');
                return json([{ id: 42 }]);
            }
            if (url.searchParams.get('action') === 'chapter_list') {
                expect(url.searchParams.get('manga_id')).toBe('42');
                return '<div><a href="https://rawkuma.net/manga/jujutsu-kaisen/chapter-1.101436/"><span>Chapter 1 <small>new</small></span><time datetime="2026-12-01"></time></a></div>';
            }
            return '<section data-image-data="1"><img src="https://cdn.test/1.jpg"><img src="https://cdn.test/2.jpg"></section>';
        });
        const connector = new Rawkuma();
        expect(await connector._getChapters({ id: '/manga/jujutsu-kaisen/' })).toEqual([
            { id: '/manga/jujutsu-kaisen/chapter-1.101436/', title: 'Chapter 1' },
        ]);
        expect(
            await connector._getPages({ id: '/manga/jujutsu-kaisen/chapter-1.101436/' }),
        ).toEqual(['https://cdn.test/1.jpg', 'https://cdn.test/2.jpg']);
    });
});

describe('ManhwaX', () => {
    it('should read the pages of the list, and the images of a chapter from the API', async () => {
        const Manhwax = await load('Manhwax');
        site((url) => {
            if (url.pathname === '/manga-list') {
                const page = Number(url.searchParams.get('page') || 1);
                return `<div class="hx-grid"><a class="hx-card" href="https://manhwax.pro/webtoon/w-${page}"><span class="hx-title">W ${page}</span></a></div>${
                    page < 2 ? '<a rel="next" href="?page=2">Next</a>' : ''
                }`;
            }
            return json({ images: ['https://cdn.test/1.jpg'] });
        });
        const connector = new Manhwax();
        expect(await connector._getMangas()).toEqual([
            { id: '/webtoon/w-1', title: 'W 1' },
            { id: '/webtoon/w-2', title: 'W 2' },
        ]);
        expect(await connector._getPages({ id: '/webtoon/w-1/chapter-3' })).toEqual([
            'https://manhwax.pro/api/img?url=https%3A%2F%2Fcdn.test%2F1.jpg',
        ]);
        expect(requests.at(-1).url).toBe('https://manhwax.pro/api/chapter/w-1/chapter-3');
    });
});

describe('Sky Mangas', () => {
    it('should read the list, the chapters and the images from the API', async () => {
        const SkyMangas = await load('SkyMangas');
        site((url) => {
            const page = Number(url.searchParams.get('page'));
            if (url.pathname === '/api/v1/manhuas/search') {
                return json({
                    data: [{ id: 'i' + page, slug: 's-' + page, title: 'S ' + page }],
                    meta: { page, totalPages: 2 },
                });
            }
            if (url.pathname === '/api/v1/manhuas/s-1') {
                return json({ data: { id: 'i1', slug: 's-1', title: 'S 1' } });
            }
            if (url.pathname === '/api/v1/chapters/manhua/i1') {
                return json({
                    data: [{ chapterNumber: 3.0, title: 'Fin' }, { chapterNumber: 2.5 }],
                    meta: { page: 1, totalPages: 1 },
                });
            }
            return json({ data: { pages: [{ pageNumber: 1, imageUrl: '/storage/p1.webp' }] } });
        });
        const connector = new SkyMangas();
        expect(await connector._getMangas()).toEqual([
            { id: 's-1', title: 'S 1' },
            { id: 's-2', title: 'S 2' },
        ]);
        expect(await connector._getChapters({ id: 's-1' })).toEqual([
            { id: 's-1/3', title: 'Capítulo 3: Fin' },
            { id: 's-1/2.5', title: 'Capítulo 2.5' },
        ]);
        expect(await connector._getPages({ id: 's-1/3' })).toEqual([
            'https://api.skymangas.com/storage/p1.webp',
        ]);
        expect(requests.at(-1).url).toBe('https://api.skymangas.com/api/v1/chapters/s-1/3');
    });
});

describe('ShadowMangas and Tempest Scans', () => {
    it('should read the series of ShadowMangas until a page is empty, and its chapters oldest first', async () => {
        const ShadowMangas = await load('ShadowMangas');
        site((url) => {
            if (url.pathname === '/api/series-locales/') {
                return json(
                    url.searchParams.get('page') === '1' ? [{ publicId: 'p1', titulo: 'Uno' }] : [],
                );
            }
            return json([
                { publicId: 'c2', numeroCapitulo: 2, titulo: '' },
                { publicId: 'c1', numeroCapitulo: 1, titulo: 'Inicio' },
            ]);
        });
        const connector = new ShadowMangas();
        connector.wait = vi.fn(async () => undefined);
        expect(await connector._getMangas()).toEqual([{ id: 'p1', title: 'Uno' }]);
        expect(await connector._getChapters({ id: 'p1' })).toEqual([
            { id: 'c1', title: 'Cap. 1 Inicio' },
            { id: 'c2', title: 'Cap. 2' },
        ]);
    });

    it('should ask the RPC API of Tempest Scans with its arguments as json', async () => {
        const TempestScans = await load('TempestScans');
        const bodies = [];
        site(async (url, request) => {
            bodies.push([url.pathname, JSON.parse(await request.text())]);
            return url.pathname.endsWith('/byMangaSlug')
                ? json({ json: [{ slug: 'bolum-1', number: 1 }] })
                : json({ json: [{ pages: [{ imageUrl: 'https://cdn.test/1.webp' }] }] });
        });
        const connector = new TempestScans();
        const manga = { id: 'manga-x' };
        expect(await connector._getChapters(manga)).toEqual([{ id: 'bolum-1', title: 'Bölüm 1' }]);
        expect(await connector._getPages({ id: 'bolum-1', manga })).toEqual([
            'https://cdn.test/1.webp',
        ]);
        expect(bodies).toEqual([
            ['/api/rpc/chapter/byMangaSlug', { json: { slug: 'manga-x' } }],
            [
                '/api/rpc/release/byChapterSlug',
                { json: { mangaSlug: 'manga-x', chapterSlug: 'bolum-1' } },
            ],
        ]);
    });
});

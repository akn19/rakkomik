// @vitest-environment happy-dom
// Kiryuu (Natsu ID), Ikiru (its API), Noromax (MangaThemesia), Komiku and ReYume (ZeistManga on Blogger), as the extensions of
// Keiyoushi read them. The fake sites answer with the markup and the data that the websites gave on 2026-12-12, and the
// pages go through fetchDOM as in the application: createDOM turns every `img` into a `source` there.

let Kiryuu = null;
let Ikiru = null;
let Noromax = null;
let Komiku = null;
let Reyume = null;
let unescapeEntities = null;
let EventListeners = null;

beforeAll(async () => {
    Kiryuu = (await import('../mjs/connectors/Kiryuu.mjs')).default;
    Ikiru = (await import('../mjs/connectors/Ikiru.mjs')).default;
    Noromax = (await import('../mjs/connectors/Noromax.mjs')).default;
    Komiku = (await import('../mjs/connectors/Komiku.mjs')).default;
    Reyume = (await import('../mjs/connectors/Reyume.mjs')).default;
    ({ unescapeEntities } = await import('../mjs/connectors/templates/NatsuId.mjs'));
    EventListeners = (await import('../mjs/engine/Enums.mjs')).default.EventListener;
});

let requests = null;

beforeEach(() => {
    globalThis.Engine = {
        Settings: { save: vi.fn() },
        Request: { fetchUI: vi.fn() },
        // a new manga looks for its folder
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

// the website: `answer(url)` gives the answer of a request (an object is JSON, a string is a page)
function site(answer) {
    requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            requests.push(request.url);
            const value = await answer(new URL(request.url));
            if (value instanceof Response) {
                return value;
            }
            return typeof value === 'string'
                ? new Response(value, { headers: { 'content-type': 'text/html; charset=utf-8' } })
                : new Response(JSON.stringify(value), {
                      headers: { 'content-type': 'application/json' },
                  });
        }),
    );
}

describe('Kiryuu', () => {
    const CHAPTERS = `
        <div><a href="https://v7.kiryuu.to/manga/i-love-amy/chapter-10.850646/" class="w-full">
            <div><img alt="Chapter 10" src="https://v7.kiryuu.to/wp-content/uploads/a.jpg"></div>
            <div><span>Chapter 10<b class="badge">NEW</b></span><time datetime="2026-12-11T11:30:00Z">7 hours ago</time></div>
        </a></div>
        <div><a href="https://v7.kiryuu.to/manga/i-love-amy/chapter-9.850383/" class="w-full">
            <div><span>Chapter 9</span><time datetime="2026-12-10T11:30:00Z">1 day ago</time></div>
        </a></div>
        <div><a href="https://v7.kiryuu.to/manga/i-love-amy/">no chapter</a></div>`;

    it('should take the mangas from the REST API of WordPress, page by page, with their dates', async () => {
        site((url) => {
            const page = Number(url.searchParams.get('page'));
            return new Response(
                JSON.stringify([
                    {
                        id: 850297 + page,
                        slug: `manga-${page}`,
                        title: { rendered: `Amy&#8217;s Love ${page}` },
                        link: `https://v7.kiryuu.to/manga/manga-${page}/`,
                        modified_gmt: '2026-12-11T11:30:00',
                    },
                ]),
                { headers: { 'content-type': 'application/json', 'x-wp-totalpages': '3' } },
            );
        });
        const mangas = await new Kiryuu()._getMangas();
        expect(mangas).toEqual(
            [1, 2, 3].map((page) => ({
                id: `/manga/manga-${page}/`,
                title: `Amy’s Love ${page}`,
                updated: Date.parse('2026-12-11T11:30:00Z'),
            })),
        );
        const first = new URL(requests[0]);
        expect(first.origin + first.pathname).toBe('https://v7.kiryuu.to/wp-json/wp/v2/manga');
        expect(first.searchParams.get('per_page')).toBe('100');
    });

    it('should ask for the chapters with the id of the manga, and name them as the span does', async () => {
        site((url) => (url.pathname === '/wp-json/wp/v2/manga' ? [{ id: 850297 }] : CHAPTERS));
        const chapters = await new Kiryuu()._getChapters({
            id: '/manga/i-love-amy/',
            title: 'I Love Amy',
        });
        expect(chapters).toEqual([
            { id: '/manga/i-love-amy/chapter-10.850646/', title: 'Chapter 10' },
            { id: '/manga/i-love-amy/chapter-9.850383/', title: 'Chapter 9' },
        ]);
        expect(new URL(requests[0]).searchParams.get('slug[]')).toBe('i-love-amy');
        const list = new URL(requests[1]);
        expect(list.pathname).toBe('/wp-admin/admin-ajax.php');
        expect(Object.fromEntries(list.searchParams)).toEqual({
            manga_id: '850297',
            page: '1',
            action: 'chapter_list',
        });
    });

    it('should take the pages of the reader, without the images of advertisement', async () => {
        site(
            () => `<section class="w-full" data-image-data="1">
                <img src="https://cdn.kiryuu.io/I/i-love-amy/10/1.jpg">
                <img src="https://cdn.kiryuu.io/I/i-love-amy/10/iklan.jpg">
                <img src="https://cdn.kiryuu.io/I/i-love-amy/10/2.jpg">
            </section><img src="https://v7.kiryuu.to/logo.png">`,
        );
        const pages = await new Kiryuu()._getPages({ id: '/manga/i-love-amy/chapter-10.850646/' });
        expect(pages).toEqual([
            'https://cdn.kiryuu.io/I/i-love-amy/10/1.jpg',
            'https://cdn.kiryuu.io/I/i-love-amy/10/2.jpg',
        ]);
    });

    it('should be at v7.kiryuu.to, a setting that the user can change, and know the links of the former domains', () => {
        const connector = new Kiryuu();
        expect(connector.url).toBe('https://v7.kiryuu.to');
        connector.url = 'https://v8.kiryuu.to/';
        expect(connector.url).toBe('https://v8.kiryuu.to');
        expect(Engine.Settings.save).toHaveBeenCalled();
        for (const link of [
            'https://v8.kiryuu.to/manga/x/',
            'https://kiryuu.org/manga/x/',
            'https://v7.kiryuu.to/manga/x/',
        ]) {
            expect(connector.canHandleURI(new URL(link))).toBe(true);
        }
        expect(connector.canHandleURI(new URL('https://kiryuu.example/manga/x/'))).toBe(false);
    });

    it.each([
        ['Amy&#8217;s', 'Amy’s'],
        ['Tom &amp; Jerry', 'Tom & Jerry'],
        ['&#x2665;', '♥'],
        ['&nosuch;', '&nosuch;'],
    ])('should read the title %s as %s', (text, expected) => {
        expect(unescapeEntities(text)).toBe(expected);
    });
});

describe('Ikiru', () => {
    const SLUG = 'i-was-immediately-mistaken-for-a-monster-genius-actor';
    const ok = (data, pagination) => ({
        success: true,
        data,
        ...(pagination ? { pagination } : {}),
    });

    it('should take the series from the API, 50 at a time, as paths of the former website', async () => {
        site((url) => {
            const page = Number(url.searchParams.get('page'));
            return ok([{ title: ` Series ${page} `, slug: `series-${page}` }], {
                page,
                totalPages: 3,
                hasNextPage: page < 3,
            });
        });
        const mangas = await new Ikiru()._getMangas();
        expect(mangas).toEqual(
            [1, 2, 3].map((page) => ({ id: `/manga/series-${page}/`, title: `Series ${page}` })),
        );
        expect(new URL(requests[0]).searchParams.get('limit')).toBe('50');
        expect(new URL(requests[0]).origin).toBe('https://v2.ikiru.wtf');
    });

    it('should take the chapters from the series, with the ids and the titles of the former website', async () => {
        site(() =>
            ok({
                title: 'Aku Disangka Seorang Monster Aktor Yang Jenius',
                slug: SLUG,
                chapters: [
                    { chapterNumber: 122, title: 'Chapter 122' },
                    { chapterNumber: 12.5, title: 'chapter 12.5 - Bonus' },
                    { chapterNumber: 0, title: `${SLUG} Chapter 0` },
                    { chapterNumber: 3, title: null },
                ],
            }),
        );
        const chapters = await new Ikiru()._getChapters({ id: `/manga/${SLUG}/` });
        expect(chapters).toEqual([
            { id: `/manga/${SLUG}/chapter-122`, title: 'Chapter 122' },
            { id: `/manga/${SLUG}/chapter-12.5`, title: 'Chapter 12.5 - Bonus' },
            { id: `/manga/${SLUG}/chapter-0`, title: 'Chapter 0' },
            { id: `/manga/${SLUG}/chapter-3`, title: 'Chapter 3' },
        ]);
        expect(new URL(requests[0]).pathname).toBe(`/api/v1/series/${SLUG}`);
    });

    it('should take the pages of a chapter in their order', async () => {
        site(() =>
            ok({
                pages: [
                    { pageNumber: 2, imageUrl: 'https://cdn.ikiru.id/i/x/chapter-122/002.avif' },
                    { pageNumber: 1, imageUrl: 'https://cdn.ikiru.id/i/x/chapter-122/001.avif' },
                ],
            }),
        );
        const pages = await new Ikiru()._getPages({ id: `/manga/${SLUG}/chapter-122` });
        expect(pages).toEqual([
            'https://cdn.ikiru.id/i/x/chapter-122/001.avif',
            'https://cdn.ikiru.id/i/x/chapter-122/002.avif',
        ]);
        expect(new URL(requests[0]).pathname).toBe(`/api/v1/series/${SLUG}/chapters/122`);
    });

    it('should say when the API refuses, which it does with the status 200, and ask for a fresh list of an old chapter', async () => {
        site(() => ({ success: false, data: null, message: 'Validasi query pencarian gagal' }));
        await expect(new Ikiru()._getChapters({ id: `/manga/${SLUG}/` })).rejects.toThrow(
            `Ikiru refused "/api/v1/series/${SLUG}": Validasi query pencarian gagal`,
        );
        await expect(new Ikiru()._getPages({ id: '/chapter/123/' })).rejects.toThrow(
            /Refresh the chapter list of Ikiru/,
        );
    });

    it('should know the links of the new and the former website, and keep the path of the former one for a series', async () => {
        site(() => ok({ title: 'Series', slug: SLUG, chapters: [] }));
        const connector = new Ikiru();
        for (const link of [
            `https://v2.ikiru.wtf/series/${SLUG}`,
            `https://04.ikiru.wtf/manga/${SLUG}/`,
        ]) {
            expect(connector.canHandleURI(new URL(link))).toBe(true);
        }
        expect(connector.canHandleURI(new URL('https://animeplus.id/manga/x/'))).toBe(false);
        const manga = await connector._getMangaFromURI(
            new URL(`https://v2.ikiru.wtf/series/${SLUG}`),
        );
        expect([manga.id, manga.title]).toEqual([`/manga/${SLUG}/`, 'Series']);
    });
});

describe('Noromax', () => {
    it('should leave out the chapters of the members (a lock in the number), which have no pages', async () => {
        site(
            () => `<div id="chapterlist"><ul>
                <li data-num="182🔒"><div class="chbox"><div class="eph-num"><a href="https://noromax02.my.id/x-chapter-182/"><span class="chapternum">Chapter 182</span></a></div></div></li>
                <li data-num="181"><div class="chbox"><div class="eph-num"><a href="https://noromax02.my.id/x-chapter-181/"><span class="chapternum">Chapter 181</span></a></div></div></li>
            </ul></div>`,
        );
        const chapters = await new Noromax()._getChapters({ id: '/manga/x/', title: 'X' });
        expect(chapters.map((chapter) => chapter.title)).toEqual(['Chapter 181']);
    });

    it('should list the mangas of noromax02.my.id without the language in their titles', async () => {
        site(
            () =>
                `<div id="content"><div class="soralist"><ul><li><a class="series" href="https://noromax02.my.id/manga/x-bahasa-indonesia/">X Bahasa Indonesia</a></li></ul></div></div>`,
        );
        const mangas = await new Noromax()._getMangas();
        expect(mangas).toEqual([{ id: '/manga/x-bahasa-indonesia/', title: 'X' }]);
        expect(requests[0]).toBe('https://noromax02.my.id/manga/list-mode/');
    });

    it('should be a setting that the user can change, and know the links of the former domains', () => {
        const connector = new Noromax();
        expect(connector.url).toBe('https://noromax02.my.id');
        for (const link of [
            'https://noromax.my.id/manga/x/',
            'https://www.noromax.my.id/manga/x/',
            'https://noromax03.my.id/manga/x/',
        ]) {
            expect(connector.canHandleURI(new URL(link))).toBe(true);
        }
        connector.url = 'https://noromax03.my.id';
        expect(connector.url).toBe('https://noromax03.my.id');
    });
});

describe('Komiku', () => {
    const card = (slug, title) =>
        `<article class="manga-card"><a href="/manga/${slug}/"><img class="lazy" src="https://komiku.org/asset/img/lazy.jpg"></a><div><h4><a href="/manga/${slug}/"> ${title} </a></h4></div></article>`;

    it('should read the list of every type, page by page, and list a manga once', async () => {
        site((url) => {
            const type = url.searchParams.get('tipe');
            const page = Number(url.searchParams.get('halaman'));
            const pages = type === 'manga' ? 2 : 1;
            const cards =
                type === 'manhwa'
                    ? card('manga-1', 'Manga 1')
                    : card(`${type}-${page}`, `${type} ${page}`);
            return `<div class="page-info">Halaman ${page} dari ${pages}</div>${cards}`;
        });
        const mangas = await new Komiku()._getMangas();
        expect(mangas).toEqual([
            { id: '/manga/manga-1/', title: 'manga 1' },
            { id: '/manga/manga-2/', title: 'manga 2' },
            { id: '/manga/manhua-1/', title: 'manhua 1' },
        ]);
        expect(requests[0]).toBe('https://komiku.org/daftar-komik/?tipe=manga&halaman=1');
    });

    it('should take the pages that have a data-src, not the opening image of the website', async () => {
        site(
            () => `<div id="Baca_Komik"><img src="https://komiku.org/asset/img/opening.webp">
                <img data-src="https://img.mangaku.top/uploads2/2566503-1.jpeg" class="klazy ww">
                <img data-src="https://img.mangaku.top/uploads2/2566503-2_part1.jpeg" class="klazy ww"></div>`,
        );
        const pages = await new Komiku()._getPages({ id: '/50kg-cinderella-chapter-8/' });
        expect(pages).toEqual([
            'https://img.mangaku.top/uploads2/2566503-1.jpeg',
            'https://img.mangaku.top/uploads2/2566503-2_part1.jpeg',
        ]);
    });

    it('should take the title of a manga of a link of komiku.org or komiku.id', async () => {
        site(
            () => `<h1><span>Komik <span itemprop="name">-50kg Cinderella</span></span></h1>
                <table id="Daftar_Chapter"><tr><td class="judulseries"><meta itemprop="position" content="1"><a href="/50kg-cinderella-chapter-8/">Chapter 8</a></td></tr></table>`,
        );
        const connector = new Komiku();
        expect(connector.canHandleURI(new URL('https://komiku.id/manga/50kg-cinderella/'))).toBe(
            true,
        );
        const manga = await connector._getMangaFromURI(
            new URL('https://komiku.id/manga/50kg-cinderella/'),
        );
        expect([manga.id, manga.title]).toEqual(['/manga/50kg-cinderella/', '-50kg Cinderella']);
        expect(requests[0]).toBe('https://komiku.org/manga/50kg-cinderella/');
        const chapters = await connector._getChapters(manga);
        expect(chapters).toEqual([{ id: '/50kg-cinderella-chapter-8/', title: 'Chapter 8' }]);
    });
});

describe('ReYume', () => {
    const entry = (title, href) => ({ link: [{ rel: 'alternate', title, href }] });

    it('should take the chapters from the feed of the label that the page of the series checks', async () => {
        site((url) => {
            if (url.pathname.endsWith('.html')) {
                return `<h1 itemprop='name'>Moriagaranai Date</h1><script>clwd.run('Moriagaranai Date');</script>`;
            }
            return {
                feed: {
                    entry: [
                        entry(
                            'Moriagaranai Date',
                            'https://www.re-yume.my.id/2025/12/moriagaranai-date.html',
                        ),
                        entry(
                            'Moriagaranai Date Chapter 21',
                            'https://www.re-yume.my.id/2026/12/moriagaranai-date-chapter-21.html',
                        ),
                        entry(
                            'Moriagaranai Date Chapter 20 - Revisi',
                            'https://www.re-yume.my.id/2026/11/moriagaranai-date-chapter-20.html',
                        ),
                    ],
                },
            };
        });
        const chapters = await new Reyume()._getChapters({
            id: '/2025/12/moriagaranai-date.html',
            title: 'Moriagaranai Date',
        });
        expect(chapters).toEqual([
            { id: '/2026/12/moriagaranai-date-chapter-21.html', title: 'Chapter 21' },
            { id: '/2026/11/moriagaranai-date-chapter-20.html', title: 'Chapter 20 - Revisi' },
        ]);
        const feed = new URL(requests[1]);
        expect(feed.pathname).toBe('/feeds/posts/default/-/Moriagaranai%20Date');
        expect(feed.searchParams.get('max-results')).toBe('500');
    });

    it('should read the feeds 500 entries at a time until one is not full', async () => {
        site((url) => {
            const start = Number(url.searchParams.get('start-index'));
            const count = start === 1 ? 500 : 3;
            return {
                feed: {
                    entry: Array.from({ length: count }, (_, index) =>
                        entry(
                            `Series ${start + index}`,
                            `https://www.re-yume.my.id/series-${start + index}.html`,
                        ),
                    ),
                },
            };
        });
        const mangas = await new Reyume()._getMangas();
        expect(mangas).toHaveLength(503);
        expect(requests.map((request) => new URL(request).searchParams.get('start-index'))).toEqual(
            ['1', '501'],
        );
        expect(new URL(requests[0]).pathname).toBe('/feeds/posts/default/-/Series');
    });

    it('should take the pages from the raw content of the chapter', async () => {
        site(
            () =>
                `<article><textarea id="zeist-raw-data" class="hidden">&lt;div class="separator"&gt;&lt;a href="#"&gt;&lt;img src="https://blogger.googleusercontent.com/img/b/R29v/s1600-rw/000.jpg"&gt;&lt;/a&gt;&lt;/div&gt;&lt;div class="separator"&gt;&lt;img src="https://blogger.googleusercontent.com/img/b/R29v/s1600-rw/001.jpg"&gt;&lt;/div&gt;&lt;p&gt;&lt;img src="https://www.re-yume.my.id/credit.png"&gt;&lt;/p&gt;</textarea></article>`,
        );
        const pages = await new Reyume()._getPages({
            id: '/2026/12/moriagaranai-date-chapter-21.html',
            title: 'Chapter 21',
        });
        expect(pages).toEqual([
            'https://blogger.googleusercontent.com/img/b/R29v/s1600-rw/000.jpg',
            'https://blogger.googleusercontent.com/img/b/R29v/s1600-rw/001.jpg',
        ]);
    });

    it('should say which chapter holds no pages', async () => {
        site(() => '<article>nothing</article>');
        await expect(new Reyume()._getPages({ id: '/x.html', title: 'Chapter 1' })).rejects.toThrow(
            'The chapter "Chapter 1" holds no pages!',
        );
    });
});

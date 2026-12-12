// @vitest-environment happy-dom
// Lui Novel and Rue Novel (the WordPress theme luinovel, read through the REST API), Kaori TL (a Blogger blog whose labels
// are its series) and Mus World Novel (a blog of WordPress.com whose series are posts that list their chapters). The fake
// websites answer with the shapes that the real ones had on 2026-12-12; the text of a chapter is taken by the engine
// (Engine.Request.fetchNovel), which is checked to be asked with the right container.

let LuiNovel = null;
let RueNovel = null;
let KaoriTranslation = null;
let MusWorldNovel = null;
let EventListeners = null;

beforeAll(async () => {
    LuiNovel = (await import('../mjs/connectors/LuiNovel.mjs')).default;
    RueNovel = (await import('../mjs/connectors/RueNovel.mjs')).default;
    KaoriTranslation = (await import('../mjs/connectors/KaoriTranslation.mjs')).default;
    MusWorldNovel = (await import('../mjs/connectors/MusWorldNovel.mjs')).default;
    EventListeners = (await import('../mjs/engine/Enums.mjs')).default.EventListener;
});

let requests = null;
let fetchNovel = null;

beforeEach(() => {
    fetchNovel = vi.fn(async (request) => `novel:${request.url}`);
    globalThis.Engine = {
        Settings: { save: vi.fn(), addEventListener: vi.fn() },
        Storage: { sanatizePath: (path) => path },
        Request: { fetchNovel },
    };
    vi.stubGlobal('EventListener', EventListeners);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete globalThis.Engine;
});

// the website: `answer(url)` gives a Response, an object (JSON) or a page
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

const json = (value, pages = 1) =>
    new Response(JSON.stringify(value), {
        headers: { 'content-type': 'application/json', 'x-wp-totalpages': String(pages) },
    });

describe('the theme of Lui Novel', () => {
    const categories = [
        { id: 239, name: 'Magical Explorer', slug: 'magical-explorer', count: 153 },
        { id: 130, name: 'Light Novel', slug: 'light-novel', count: 100 },
        { id: 131, name: 'Manga', slug: 'manga', count: 229 },
        { id: 221, name: 'ongoing', slug: 'ongoing', count: 111 },
        { id: 216, name: '2026', slug: '2026', count: 20 },
        {
            id: 263,
            name: 'Killed Again, Mr. Detective',
            slug: 'killed-again-mr-detective',
            count: 0,
        },
        { id: 240, name: 'Suki na Ko &#8211; Futago', slug: 'suki-na-ko', count: 51 },
    ];

    it('should list the series, without the categories that are none and the empty ones', async () => {
        site(() => json(categories));
        expect(await new LuiNovel()._getMangas()).toEqual([
            { id: '/magical-explorer/', title: 'Magical Explorer' },
            { id: '/suki-na-ko/', title: 'Suki na Ko – Futago' },
        ]);
        const uri = new URL(requests[0]);
        expect(uri.origin + uri.pathname).toBe('https://luinovel.site/wp-json/wp/v2/categories');
        expect(uri.searchParams.get('per_page')).toBe('100');
    });

    it('should list the chapters of a series, without its page to download the book and without its name', async () => {
        site((url) => {
            if (url.pathname.endsWith('/categories')) {
                return json([categories[0]]);
            }
            const page = Number(url.searchParams.get('page'));
            return json(
                page === 1
                    ? [
                          {
                              link: 'https://luinovel.site/magical-explorer/magexp-chapter9-vol14/',
                              title: { rendered: 'Magical Explorer Chapter 9 Volume 14' },
                          },
                          {
                              link: 'https://luinovel.site/light-novel/magical-explorer-ln-id/',
                              title: { rendered: 'Magical Explorer Bahasa Indonesia Light Novel' },
                          },
                      ]
                    : [
                          {
                              link: 'https://luinovel.site/magical-explorer/magexp-bonus/',
                              title: { rendered: 'Bonus Story &#8220;Game Center&#8221;' },
                          },
                      ],
                2,
            );
        });
        const chapters = await new LuiNovel()._getChapters({ id: '/magical-explorer/' });
        expect(chapters).toEqual([
            { id: '/magical-explorer/magexp-chapter9-vol14/', title: 'Chapter 9 Volume 14' },
            { id: '/magical-explorer/magexp-bonus/', title: 'Bonus Story “Game Center”' },
        ]);
        expect(new URL(requests[0]).searchParams.get('slug')).toBe('magical-explorer');
        expect(new URL(requests[1]).searchParams.get('categories')).toBe('239');
    });

    it('should take the text of the reader of a chapter, without its advertisements', async () => {
        site(() => json([]));
        const pages = await new RueNovel()._getPages({ id: '/nazeka/naze-ch1-vol1/' });
        expect(pages).toEqual(['novel:https://ruenovel.site/nazeka/naze-ch1-vol1/']);
        expect(fetchNovel).toHaveBeenCalledWith(
            expect.objectContaining({ url: 'https://ruenovel.site/nazeka/naze-ch1-vol1/' }),
            'div.entry-content.reader-content',
            { obstacles: 'div.ad-slot, ins.adsbygoogle, script, style' },
        );
    });

    it('should take a series of a link of a chapter, and no page of the website', async () => {
        site(() => json([categories[0]]));
        const manga = await new LuiNovel()._getMangaFromURI(
            new URL('https://luinovel.site/magical-explorer/magexp-chapter9-vol14/'),
        );
        expect([manga.id, manga.title]).toEqual(['/magical-explorer/', 'Magical Explorer']);
        await expect(
            new LuiNovel()._getMangaFromURI(new URL('https://luinovel.site/light-novel/x/')),
        ).rejects.toThrow('is no series of Lui Novel');
    });
});

describe('Kaori TL', () => {
    const entry = (title, path) => ({
        title: { $t: title },
        link: [
            { rel: 'replies', href: 'https://kaoritranslation.blogspot.com/feeds/x/comments' },
            { rel: 'alternate', href: `https://kaoritranslation.blogspot.com${path}` },
        ],
    });

    it('should list the labels of the blog as its series', async () => {
        site(() => ({
            feed: { category: [{ term: 'Magical Explorer' }, { term: '[ENG] Gamers ' }] },
        }));
        expect(await new KaoriTranslation()._getMangas()).toEqual([
            { id: '/search/label/Magical%20Explorer', title: 'Magical Explorer' },
            { id: '/search/label/%5BENG%5D%20Gamers%20', title: '[ENG] Gamers' },
        ]);
        expect(new URL(requests[0]).pathname).toBe('/feeds/posts/summary');
    });

    it('should read the posts of a label page by page, by as many as the feed handed out', async () => {
        site((url) => {
            const start = Number(url.searchParams.get('start-index'));
            const entries = {
                1: [
                    entry('Volume 14 Chapter 9', '/2026/12/a.html'),
                    entry('Volume 14 Chapter 8', '/2026/12/b.html'),
                ],
                3: [entry('Volume 1 Prolog', '/2024/01/c.html')],
            }[start];
            return { feed: { entry: entries } };
        });
        const chapters = await new KaoriTranslation()._getChapters({
            id: '/search/label/Magical%20Explorer',
        });
        expect(chapters).toEqual([
            { id: '/2026/12/a.html', title: 'Volume 14 Chapter 9' },
            { id: '/2026/12/b.html', title: 'Volume 14 Chapter 8' },
            { id: '/2024/01/c.html', title: 'Volume 1 Prolog' },
        ]);
        expect(requests.map((request) => new URL(request).searchParams.get('start-index'))).toEqual(
            ['1', '3', '4'],
        );
        expect(new URL(requests[0]).pathname).toBe('/feeds/posts/summary/-/Magical%20Explorer');
    });

    it('should take the body of a post as the text of a chapter, and a series of the link of its label', async () => {
        site(() => '');
        const connector = new KaoriTranslation();
        await connector._getPages({ id: '/2026/12/a.html' });
        expect(fetchNovel).toHaveBeenCalledWith(
            expect.objectContaining({
                url: 'https://kaoritranslation.blogspot.com/2026/12/a.html',
            }),
            'div.post-body',
            { obstacles: 'script, style, ins.adsbygoogle' },
        );
        const manga = await connector._getMangaFromURI(
            new URL('https://kaoritranslation.blogspot.com/search/label/Magical%20Explorer'),
        );
        expect([manga.id, manga.title]).toEqual([
            '/search/label/Magical%20Explorer',
            'Magical Explorer',
        ]);
    });
});

describe('Mus World Novel', () => {
    const POST = 'https://musworldnovel.wordpress.com';

    it('should list the series that the buttons of the home page lead to, without the manga', async () => {
        site((url) => {
            if (url.pathname === '/') {
                return `<div class="wp-block-buttons">
                    <a class="wp-block-button__link" href="${POST}/2021/04/06/light-novel-kage/">Baca LN</a>
                    <a class="wp-block-button__link" href="${POST}/2021/06/23/shadow-gaiden/">Baca Manga Spin-Off</a>
                    <a class="wp-block-button__link" href="${POST}/2022/08/02/web-novel-kage/">Baca WN</a>
                    <a class="wp-block-button__link" href="https://remusworld.wordpress.com/project-novel/">Projek LN Lain</a>
                </div><nav><a href="${POST}/2022/08/02/web-novel-kage/">Baca WN</a><a href="${POST}/contact/">Contact</a></nav>`;
            }
            return `<h1 class="entry-title">${url.pathname.includes('light') ? 'Light Novel Kage' : 'Web Novel Kage'}</h1>`;
        });
        expect(await new MusWorldNovel()._getMangas()).toEqual([
            { id: '/2021/04/06/light-novel-kage/', title: 'Light Novel Kage' },
            { id: '/2022/08/02/web-novel-kage/', title: 'Web Novel Kage' },
        ]);
    });

    it('should list the chapters that the post of a series links, once each, the newest first', async () => {
        site(
            () => `<div class="entry-content">
                <a href="${POST}/2023/10/30/prolog/">Prolog : Mereka</a>
                <a href="${POST}/2023/10/31/chapter-1/">Chapter 1 :  Jack</a>
                <a href="${POST}/2023/10/31/chapter-1/">Chapter 1 : Jack</a>
                <a href="${POST}/2021/04/06/light-novel-kage/">this post</a>
                <a href="https://drive.google.com/x">PDF</a>
            </div>`,
        );
        expect(
            await new MusWorldNovel()._getChapters({ id: '/2021/04/06/light-novel-kage/' }),
        ).toEqual([
            { id: '/2023/10/31/chapter-1/', title: 'Chapter 1 : Jack' },
            { id: '/2023/10/30/prolog/', title: 'Prolog : Mereka' },
        ]);
    });

    it('should read a chapter once more when its first visit loaded the page again', async () => {
        fetchNovel
            .mockRejectedValueOnce(new Error('WebFrame was removed before script could run.'))
            .mockResolvedValueOnce('novel:text');
        expect(await new MusWorldNovel()._getPages({ id: '/2023/10/31/chapter-1/' })).toEqual([
            'novel:text',
        ]);
        expect(fetchNovel).toHaveBeenCalledTimes(2);
        expect(fetchNovel.mock.calls[0][1]).toBe('div.entry-content');

        fetchNovel.mockReset().mockRejectedValue(new Error('No text was found'));
        await expect(new MusWorldNovel()._getPages({ id: '/x/' })).rejects.toThrow(
            'No text was found',
        );
        expect(fetchNovel).toHaveBeenCalledTimes(1);
    });
});

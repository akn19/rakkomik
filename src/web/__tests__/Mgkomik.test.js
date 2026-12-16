// @vitest-environment happy-dom
// MGKOMIK (one.mgkomik.to): the list comes from /api/browse (JSON with the cards of a page as HTML), the chapters are the
// links of #chList, the pages the images of the reader (#rdPages). The site answers with the markup that it had on
// 2026-12-16, and the pages go through fetchDOM as in the application: createDOM turns every `img` into a `source`.

let Mgkomik = null;

beforeAll(async () => {
    Mgkomik = (await import('../mjs/connectors/Mgkomik.mjs')).default;
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const CHAPTER = 'https://one.mgkomik.to/komik/50kg-no-cinderella/chapter-32/';

// the site: every request gets a page with this body
function site(body) {
    vi.stubGlobal(
        'fetch',
        vi.fn(
            async () =>
                new Response(
                    `<html><head><title>MGKOMIK</title></head><body>${body}</body></html>`,
                    {
                        headers: { 'content-type': 'text/html; charset=utf-8' },
                    },
                ),
        ),
    );
    return new Mgkomik();
}

const payloadOf = (uri) =>
    JSON.parse(Buffer.from(new URL(uri).searchParams.get('payload'), 'base64').toString());

describe('MGKOMIK', () => {
    it('should take the images of the reader as the pages, and not the images around it', async () => {
        const connector = site(`
            <main id="main" class="reader">
                <div class="ad-slot ad-reader_top"><a href="https://ads.example/login"><img src="https://v1.mgkomik.cc/banner/penta.gif" alt="Sponsored"></a></div>
                <div class="rd-pages" id="rdPages">
                    <figure class="rd-page" data-i="0"><img src="https://static2.downloader-app.eu.org/manga/50kg-no-cinderella/chapter-32/images-1-0.webp" alt="50kg Chapter 32 halaman 1" fetchpriority="high"></figure>
                    <figure class="rd-page" data-i="1"><img src="https://static2.downloader-app.eu.org/manga/50kg-no-cinderella/chapter-32/images-1-1.webp" alt="50kg Chapter 32 halaman 2" loading="lazy"></figure>
                    <figure class="rd-page" data-i="2"><img src="/images/chapter-32/image-2.webp" alt="50kg Chapter 32 halaman 3"></figure>
                </div>
                <div class="related"><img src="/wp-content/uploads/other.webp" data-cover="other"></div>
            </main>
        `);

        const pages = await connector._getPages({
            id: '/komik/50kg-no-cinderella/chapter-32/',
            title: 'Chapter 32',
        });

        expect(pages.map(payloadOf)).toEqual([
            {
                url: 'https://static2.downloader-app.eu.org/manga/50kg-no-cinderella/chapter-32/images-1-0.webp',
                referer: CHAPTER,
            },
            {
                url: 'https://static2.downloader-app.eu.org/manga/50kg-no-cinderella/chapter-32/images-1-1.webp',
                referer: CHAPTER,
            },
            { url: 'https://one.mgkomik.to/images/chapter-32/image-2.webp', referer: CHAPTER },
        ]);
    });

    it('should say that a chapter without images in its reader has no pages', async () => {
        const connector = site('<div class="rd-pages" id="rdPages"></div>');
        await expect(
            connector._getPages({ id: '/komik/a/chapter-1/', title: 'Chapter 1' }),
        ).rejects.toThrow('No pages found for Chapter 1');
    });

    it('should give the mangas of the list the date of their last chapter, for the order of the list', async () => {
        const card = (slug, title, ...dates) => `
            <article class="card" data-slug="${slug}">
                <a class="card-cover" href="/komik/${slug}/"><img src="/c.webp" alt="${title}"></a>
                <div class="card-body">
                    <h3 class="card-title" title="${title}"><a href="/komik/${slug}/">${title}</a></h3>
                    <div class="card-chapters">${dates
                        .map(
                            (date, index) =>
                                `<a class="ch-row" href="/komik/${slug}/chapter-${9 - index}/"><span class="ch-pill">Chapter ${9 - index}</span><time datetime="${date}" title="lalu">lalu</time></a>`,
                        )
                        .join('')}</div>
                </div>
            </article>`;
        const connector = new Mgkomik();
        const asked = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (request) => {
                asked.push(request);
                return Response.json({
                    page: 1,
                    pages: 248,
                    html: `<div class="cards">${card('a', '-50kg no Cinderella', '2026-12-16T19:50:32+07:00', '2026-12-09T10:00:00+07:00')}${card('d', 'D')}</div>`,
                });
            }),
        );

        expect(await connector._getMangasPage(1)).toEqual({
            mangas: [
                {
                    id: '/komik/a/',
                    title: '-50kg no Cinderella',
                    updated: Date.UTC(2026, 11, 16, 12, 50, 32),
                },
                { id: '/komik/d/', title: 'D', updated: undefined },
            ],
            totalPages: 248,
        });
        expect(asked[0].url).toBe('https://one.mgkomik.to/api/browse?order=alphabet&page=1');
    });

    it('should take the links of the former domains, and ask the new one for them', async () => {
        vi.stubGlobal(
            'EventListener',
            (await import('../mjs/engine/Enums.mjs')).default.EventListener,
        );
        globalThis.Engine = { Storage: { sanatizePath: (path) => path } };
        const connector = site('<h1 class="d-title">The Locked Classroom</h1>');
        for (const host of ['one.mgkomik.to', 'web1.mgkomik.cc', 'id.mgkomik.cc']) {
            expect(connector.canHandleURI(new URL(`https://${host}/komik/a/chapter-1/`))).toBe(
                true,
            );
        }
        expect(connector.canHandleURI(new URL('https://komentar.mgkomik.cc/komik/a/'))).toBe(false);
        expect(connector.canHandleURI(new URL('https://one.mgkomik.to/search/'))).toBe(false);

        const manga = await connector._getMangaFromURI(
            new URL('https://web1.mgkomik.cc/komik/the-locked-classroom/chapter-13/'),
        );

        expect([manga.id, manga.title]).toEqual([
            '/komik/the-locked-classroom/',
            'The Locked Classroom',
        ]);
        expect(fetch.mock.calls[0][0].url).toBe(
            'https://one.mgkomik.to/komik/the-locked-classroom/',
        );
        delete globalThis.Engine;
    });

    describe('the update of the list', () => {
        const NOW = Date.UTC(2026, 11, 6, 12);
        const HOUR = 60 * 60 * 1000;

        // a page of the list: its comics with the time [ms] since their latest chapter, and the number of pages
        const listPage = (cards, pages) => ({
            pages,
            html: cards
                .map(
                    ([slug, since]) => `<article class="card">
                        <h3 class="card-title"><a href="/komik/${slug}/">${slug}</a></h3>
                        ${since ? `<a class="ch-row"><time datetime="${new Date(NOW - since).toISOString()}">lalu</time></a>` : ''}
                    </article>`,
                )
                .join(''),
        });

        // the website: `pages` answers "<order> <page>", every request is kept
        function listing(pages, stored) {
            vi.spyOn(Date, 'now').mockReturnValue(NOW);
            const asked = [];
            vi.stubGlobal(
                'fetch',
                vi.fn(async (request) => {
                    const query = new URL(request.url).searchParams;
                    const key = `${query.get('order')} ${query.get('page')}`;
                    asked.push(key);
                    return Response.json(pages[key] || { pages: 1, html: '' });
                }),
            );
            globalThis.Engine = {
                Storage: {
                    loadMangaList: vi.fn(async () =>
                        stored ? stored : Promise.reject(new Error('no list')),
                    ),
                },
            };
            const connector = new Mgkomik();
            connector.wait = vi.fn(async () => undefined);
            return { connector, asked };
        }

        afterEach(() => {
            delete globalThis.Engine;
        });

        it('should take the whole list three pages at a time when there is no stored list', async () => {
            const { connector, asked } = listing({
                'alphabet 1': listPage([['a', HOUR]], 3),
                'alphabet 2': listPage([['b', 2 * 24 * HOUR]], 3),
                'alphabet 3': listPage([['c']], 3),
            });

            const mangas = await connector._getMangas();

            expect(mangas).toEqual([
                { id: '/komik/a/', title: 'a', updated: NOW - HOUR },
                { id: '/komik/b/', title: 'b', updated: NOW - 2 * 24 * HOUR },
                { id: '/komik/c/', title: 'c', updated: undefined },
            ]);
            expect([...asked].sort()).toEqual(['alphabet 1', 'alphabet 2', 'alphabet 3']);
        });

        it('should update a stored list from the latest pages, up to a page of comics a day older than its newest one', async () => {
            const stored = [
                { id: '/komik/old/', title: 'old', updated: NOW - 30 * 24 * HOUR },
                { id: '/komik/moved/', title: 'moved', updated: NOW - 10 * 24 * HOUR },
                { id: '/komik/newest/', title: 'newest', updated: NOW - 5 * HOUR },
            ];
            const { connector, asked } = listing(
                {
                    'latest 1': listPage(
                        [
                            ['moved', HOUR],
                            ['brand-new', 2 * HOUR],
                        ],
                        296,
                    ),
                    // not exactly in order: one of them is newer than the day before the newest of the stored list
                    'latest 2': listPage(
                        [
                            ['older', 3 * 24 * HOUR],
                            ['late', 10 * HOUR],
                        ],
                        296,
                    ),
                    'latest 3': listPage(
                        [
                            ['older-still', 2 * 24 * HOUR],
                            ['oldest', 5 * 24 * HOUR],
                        ],
                        296,
                    ),
                },
                stored,
            );

            const mangas = await connector._getMangas();

            expect(asked).toEqual(['latest 1', 'latest 2', 'latest 3']);
            expect(mangas.map((manga) => manga.id)).toEqual([
                '/komik/old/',
                '/komik/moved/',
                '/komik/newest/',
                '/komik/brand-new/',
                '/komik/older/',
                '/komik/late/',
                '/komik/older-still/',
                '/komik/oldest/',
            ]);
            expect(mangas[1].updated).toBe(NOW - HOUR);
        });

        it('should take the whole list when the stored list has no dates, or too much changed since', async () => {
            const pages = { 'alphabet 1': listPage([['a']], 1) };
            for (let page = 1; page <= 25; page++) {
                pages[`latest ${page}`] = listPage([[`n${page}`, HOUR]], 296);
            }
            let run = listing(pages, [{ id: '/komik/x/', title: 'x' }]);
            expect((await run.connector._getMangas()).map((manga) => manga.id)).toEqual([
                '/komik/a/',
            ]);
            expect(run.asked).toEqual(['alphabet 1']);

            run = listing(pages, [{ id: '/komik/x/', title: 'x', updated: NOW - 300 * 24 * HOUR }]);
            expect((await run.connector._getMangas()).map((manga) => manga.id)).toEqual([
                '/komik/a/',
            ]);
            expect(run.asked).toHaveLength(21);
            expect(run.asked[20]).toBe('alphabet 1');
        });
    });

    it('should name the chapters of the list after their number', async () => {
        const connector = site(`
            <ul class="ch-list" id="chList">
                <li data-n="32"><a href="/komik/50kg-no-cinderella/chapter-32/"><span class="ch-name">Chapter 32</span> <span class="new-badge">BARU</span> <time datetime="2026-12-16T19:50:32+07:00">28 menit lalu</time></a></li>
                <li data-n="31"><a href="/komik/50kg-no-cinderella/chapter-31/"><span class="ch-name">Chapter 31</span></a></li>
            </ul>
            <a href="/komik/50kg-no-cinderella/chapter-01/">Baca dari awal</a>
        `);

        const chapters = await connector._getChapters({
            id: '/komik/50kg-no-cinderella/',
            title: '50kg',
        });

        expect(chapters).toEqual([
            { id: '/komik/50kg-no-cinderella/chapter-32/', title: 'Chapter 32', language: '' },
            { id: '/komik/50kg-no-cinderella/chapter-31/', title: 'Chapter 31', language: '' },
        ]);
    });
});

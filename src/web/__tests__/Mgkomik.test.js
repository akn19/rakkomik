// @vitest-environment happy-dom
// MGKOMIK (web1.mgkomik.cc): the pages of a chapter are the images of the reader (#readingContent), the chapters the
// links of #chapterList. The site answers with the markup that it had on 2026-10-28, and the page goes through fetchDOM
// as in the application: createDOM turns every `img` into a `source` there.

let Mgkomik = null;
let timeOfDate = null;

beforeAll(async () => {
    ({ default: Mgkomik, timeOfDate } = await import('../mjs/connectors/Mgkomik.mjs'));
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const CHAPTER = 'https://web1.mgkomik.cc/komik/50kg-no-cinderella/chapter-32/';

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
            <img src="https://web1.mgkomik.cc/logo.png" alt="MGKOMIK">
            <div class="reading-content longstrip" id="readingContent">
                <img src="https://static.mgis.my.id/manga/50kg-no-cinderella/chapter-32/image-0.webp" alt="Page 1" data-page="1" loading="eager">
                <img src="https://static.mgis.my.id/manga/50kg-no-cinderella/chapter-32/image-1.webp" alt="Page 2" data-page="2" loading="eager">
                <img src="/images/chapter-32/image-2.webp" alt="Page 3" data-page="3">
            </div>
            <div class="related"><img class="manga-cover" src="https://static.mgis.my.id/covers/other.webp"></div>
        `);

        const pages = await connector._getPages({
            id: '/komik/50kg-no-cinderella/chapter-32/',
            title: 'Chapter 32',
        });

        expect(pages.map(payloadOf)).toEqual([
            {
                url: 'https://static.mgis.my.id/manga/50kg-no-cinderella/chapter-32/image-0.webp',
                referer: CHAPTER,
            },
            {
                url: 'https://static.mgis.my.id/manga/50kg-no-cinderella/chapter-32/image-1.webp',
                referer: CHAPTER,
            },
            { url: 'https://web1.mgkomik.cc/images/chapter-32/image-2.webp', referer: CHAPTER },
        ]);
    });

    it('should say that a chapter without images in its reader has no pages', async () => {
        const connector = site('<div class="reading-content" id="readingContent"></div>');
        await expect(
            connector._getPages({ id: '/komik/a/chapter-1/', title: 'Chapter 1' }),
        ).rejects.toThrow('No pages found for Chapter 1');
    });

    it('should give the mangas of the list the date of their last chapter, for the order of the list', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 10, 28, 12));
        const card = (slug, title, ...dates) => `
            <div class="manga-card">
                <div class="card-cover"><a href="/komik/${slug}/"><img src="https://id.mgkomik.cc/c.webp" alt="${title}"></a></div>
                <div class="card-info">
                    <a href="/komik/${slug}/" class="manga-title">${title}</a>
                    ${dates
                        .map(
                            (date, index) => `<div class="chapter-row">
                                <a href="/komik/${slug}/chapter-${9 - index}/" class="chapter-capsule">Chapter ${9 - index}</a>
                                <span class="chapter-date">${date}</span>
                            </div>`,
                        )
                        .join('')}
                </div>
            </div>`;
        const connector = site(
            card('a', '-50kg no Cinderella', '2 years ago', '3 years ago') +
                card('b', 'B', '3 hari lalu', '1 minggu lalu') +
                card('c', 'C', 'an hour ago') +
                card('d', 'D'),
        );

        const mangas = await connector._getMangasFromPage(1);

        expect(mangas).toEqual([
            {
                id: '/komik/a/',
                title: '-50kg no Cinderella',
                updated: Date.UTC(2026, 10, 28, 12) - 2 * 365 * 86400000,
            },
            { id: '/komik/b/', title: 'B', updated: Date.UTC(2026, 10, 25, 12) },
            { id: '/komik/c/', title: 'C', updated: Date.UTC(2026, 10, 28, 11) },
            { id: '/komik/d/', title: 'D', updated: undefined },
        ]);
    });

    it.each([
        ['just now', 0],
        ['baru saja', 0],
        ['kemarin', 86400000],
        ['5 minutes ago', 5 * 60000],
        ['5 menit lalu', 5 * 60000],
        ['seminggu lalu', 7 * 86400000],
        ['11 bulan yang lalu', 11 * 30 * 86400000],
        ['a year ago', 365 * 86400000],
    ])('should read "%s" as the time since then', (text, since) => {
        const now = Date.UTC(2026, 10, 28, 12);
        expect(timeOfDate(text, now)).toBe(now - since);
    });

    it('should read a date, and give nothing for a text that is no date', () => {
        expect(timeOfDate('2026-11-02')).toBe(Date.UTC(2026, 10, 2));
        expect(timeOfDate('soon')).toBeUndefined();
        expect(timeOfDate('')).toBeUndefined();
    });

    describe('the update of the list', () => {
        const NOW = Date.UTC(2026, 11, 6, 12);
        const HOUR = 60 * 60 * 1000;

        // a page of the list: its comics with the time since their latest chapter, and the number of pages
        const listPage = (cards, totalPages) => `
            ${cards
                .map(
                    ([slug, since]) => `<div class="manga-card"><div class="card-info">
                        <a href="/komik/${slug}/" class="manga-title">${slug}</a>
                        ${since ? `<div class="chapter-row"><span class="chapter-date">${since}</span></div>` : ''}
                    </div></div>`,
                )
                .join('')}
            <script>const totalPages = ${totalPages};</script>`;

        // the website: `pages` answers "<order> <page>", every request is kept
        function listing(pages, stored) {
            vi.spyOn(Date, 'now').mockReturnValue(NOW);
            const asked = [];
            vi.stubGlobal(
                'fetch',
                vi.fn(async (request) => {
                    const query = new URL(request.url).searchParams;
                    const key = `${query.get('order_by')} ${query.get('page')}`;
                    asked.push(key);
                    return new Response(
                        `<html><head><title>MGKOMIK</title></head><body>${pages[key] || ''}</body></html>`,
                        {
                            headers: { 'content-type': 'text/html; charset=utf-8' },
                        },
                    );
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
                'alphabet 1': listPage([['a', '1 hour ago']], 3),
                'alphabet 2': listPage([['b', '2 days ago']], 3),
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
                            ['moved', '1 hour ago'],
                            ['brand-new', '2 hours ago'],
                        ],
                        296,
                    ),
                    // not exactly in order: one of them is newer than the day before the newest of the stored list
                    'latest 2': listPage(
                        [
                            ['older', '3 days ago'],
                            ['late', '10 hours ago'],
                        ],
                        296,
                    ),
                    'latest 3': listPage(
                        [
                            ['older-still', '2 days ago'],
                            ['oldest', '5 days ago'],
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
                pages[`latest ${page}`] = listPage([[`n${page}`, '1 hour ago']], 296);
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
            <div id="chapterList">
                <div class="chapter-list-item">
                    <a class="chapter-link" href="/komik/50kg-no-cinderella/chapter-32/">
                        <span class="chapter-number">Chapter 32</span><span class="chapter-date">2 hari lalu</span>
                    </a>
                </div>
                <div class="chapter-list-item">
                    <a class="chapter-link" href="/komik/50kg-no-cinderella/chapter-31/">
                        <span class="chapter-number">Chapter 31</span>
                    </a>
                </div>
            </div>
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

// Bacami (v1.bacami.site): its lists of the comics name no dates (the A-Z list, the pages of the latest updates, and its
// REST API answers "Method Not Allowed"), only the feed of the latest chapters (RSS of WordPress, 10 a page) has them. The
// list takes the dates of the last updates from that feed, back to the newest date of the stored list. The feed here has
// the shape that it had on 2026-12-09.

let Bacami = null;

beforeAll(async () => {
    Bacami = await import('../mjs/connectors/Bacami.mjs');
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete globalThis.Engine;
});

const SITE = 'https://v1.bacami.site';

// a page of the feed with the chapters `[slug of the chapter, title, date]`
const feed = (
    chapters,
) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Bacami</title>
${chapters
    .map(
        ([slug, title, date]) => `<item>
    <title>${title}</title>
    <link>${SITE}/${slug}/</link>
    <pubDate>${new Date(date).toUTCString()}</pubDate>
    <description><![CDATA[<p>${title}</p>]]></description>
</item>`,
    )
    .join('\n')}
</channel></rss>`;

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 9, 8);

/**
 * The connector with the list `titles` (`[id, title]`), the stored list `stored`, and the feed `pages` (page 1 first; a
 * page after the last one answers 404). Every page of the feed that was asked for is kept.
 */
function createConnector({ titles, stored, pages }) {
    const asked = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            const url = new URL(request.url);
            const page = Number(url.searchParams.get('paged') || 1);
            asked.push(page);
            return page <= pages.length
                ? new Response(feed(pages[page - 1]), {
                      headers: { 'content-type': 'application/rss+xml' },
                  })
                : new Response('Not Found', { status: 404 });
        }),
    );
    globalThis.Engine = {
        Storage: {
            loadMangaList: vi.fn(async () => stored || Promise.reject(new Error('no list'))),
        },
    };
    const connector = new Bacami.default();
    connector.wait = vi.fn(async () => undefined);
    vi.spyOn(connector, '_getTitles').mockResolvedValue(
        titles.map(([id, title]) => ({ id, title })),
    );
    return { connector, asked };
}

const TITLES = [
    ['/komik/the-female-lead-does-it-all/', 'The Female Lead Does It All'],
    ['/komik/owari-no-seraph/', 'Owari no Seraph'],
    ['/komik/one-piece/', 'One Piece'],
    ['/komik/quiet-one/', 'Quiet One'],
];

describe('Bacami', () => {
    it('should read the chapters of a page of the feed, with their addresses, titles and dates', () => {
        expect(
            Bacami.feedItems(
                feed([['owari-no-seraph-chapter-159', 'Owari no Seraph Chapter 159', NOW]]),
            ),
        ).toEqual([
            {
                link: `${SITE}/owari-no-seraph-chapter-159/`,
                title: 'Owari no Seraph Chapter 159',
                date: NOW,
            },
        ]);
        expect(Bacami.feedItems('<item><title><![CDATA[A – Chapter 1]]></title></item>')).toEqual([
            { link: '', title: 'A – Chapter 1', date: 0 },
        ]);
    });

    it('should give the mangas the date of their latest chapter in the feed, by its address or by its title', async () => {
        const { connector, asked } = createConnector({
            titles: TITLES,
            pages: [
                [
                    [
                        'the-female-lead-does-it-all-chapter-33',
                        'The Female Lead Does It All – Chapter 33',
                        NOW,
                    ],
                    ['owari-no-seraph-chapter-159', 'Owari no Seraph Chapter 159', NOW - HOUR],
                    // an address that is not the one of the manga: its title names it
                    ['op-1170', 'One Piece – Chapter 1170', NOW - 2 * HOUR],
                ],
                [
                    [
                        'the-female-lead-does-it-all-chapter-32',
                        'The Female Lead Does It All – Chapter 32',
                        NOW - 30 * HOUR,
                    ],
                ],
            ],
        });

        const mangas = await connector._getMangas();

        expect(mangas).toEqual([
            { id: TITLES[0][0], title: TITLES[0][1], updated: NOW },
            { id: TITLES[1][0], title: TITLES[1][1], updated: NOW - HOUR },
            { id: TITLES[2][0], title: TITLES[2][1], updated: NOW - 2 * HOUR },
            // no chapter of it in the feed
            { id: TITLES[3][0], title: TITLES[3][1] },
        ]);
        // three pages at a time, to the end of the feed
        expect(asked.sort()).toEqual([1, 2, 3]);
    });

    it('should read the feed back to the newest date of the stored list only, and keep the dates it had', async () => {
        const { connector, asked } = createConnector({
            titles: TITLES,
            stored: [
                { id: TITLES[1][0], title: TITLES[1][1], updated: NOW - 5 * HOUR },
                { id: TITLES[3][0], title: TITLES[3][1], updated: NOW - 300 * HOUR },
            ],
            pages: Array.from({ length: 20 }, (_, index) => [
                ['owari-no-seraph-chapter-160', 'Owari no Seraph Chapter 160', NOW - index * HOUR],
            ]),
        });

        const mangas = await connector._getMangas();

        expect(mangas.map((manga) => manga.updated)).toEqual([
            undefined,
            NOW,
            undefined,
            NOW - 300 * HOUR,
        ]);
        // three pages at a time, until a chapter is older than an hour before the newest date of the stored list (page 8)
        expect(asked.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    it('should say that the feed failed', async () => {
        const { connector } = createConnector({ titles: TITLES, pages: [] });
        fetch.mockResolvedValue(new Response('busy', { status: 502 }));
        await expect(connector._getMangas()).rejects.toThrow(
            'Failed to receive the feed of Bacami (status: 502)',
        );
    });
});

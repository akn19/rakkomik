// Ainz Scans: an API of the LoneSeal family (templates/LoneSeal.mjs, as Soul Scans). The pages of a chapter are on several
// hosts; the ones on Blogger come in a size that the address names (/s1600/, a long page 128 pixels wide), so they are
// asked for in their full size, and the pages of advertisement that the website adds (995 to 999, 00.0 and 00.1) are left
// out. The answers here have the shape that the API gave on 2026-12-06 for disastrous-necromancer.

let Ainzscans = null;

beforeAll(async () => {
    Ainzscans = (await import('../mjs/connectors/Ainzscans.mjs')).default;
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const json = (value, status = 200) =>
    new Response(JSON.stringify(value), {
        status,
        headers: { 'content-type': 'application/json' },
    });

const payloadOf = (uri) =>
    JSON.parse(Buffer.from(new URL(uri).searchParams.get('payload'), 'base64').toString());

const BLOGGER = 'https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEj';

function createConnector(pages, flags = {}) {
    const requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            requests.push(request.url);
            return json({ chapter: { is_scrambled: null, ...flags, pages } });
        }),
    );
    return { connector: new Ainzscans(), requests };
}

const chapter = {
    id: 'chapter-77',
    title: 'Chapter 77',
    manga: { id: 'disastrous-necromancer' },
};

describe('Ainz Scans', () => {
    it('should ask for the pages on Blogger in their full size, and keep the ones of other hosts as they are', async () => {
        const { connector, requests } = createConnector([
            { image_url: `${BLOGGER}/s1600/000-1.png`, scramble_data: null },
            { image_url: 'https://cdn-2.uqni.net/users/244/2026/12/001-327-210516.jpeg' },
            { image_url: 'https://yuucdn.com/a/002.webp' },
        ]);

        expect(await connector._getPages(chapter)).toEqual([
            `${BLOGGER}/s0/000-1.png`,
            'https://cdn-2.uqni.net/users/244/2026/12/001-327-210516.jpeg',
            'https://yuucdn.com/a/002.webp',
        ]);
        expect(requests).toEqual([
            'https://api.ainzscans.uk/api/series/comic/disastrous-necromancer/chapter/chapter-77',
        ]);
    });

    it('should leave out the pages of advertisement that the website adds to a chapter', async () => {
        const { connector } = createConnector(
            [
                '001-327-210516.jpeg',
                '014-67343.jpeg',
                '997-488404.jpeg',
                '998-290398.jpeg',
                '999-770349.jpeg',
                '995.webp',
                '00.0.jpg',
                '00.1.jpg',
                '00.2.jpg',
                '1997-1.jpeg',
            ].map((name) => ({ image_url: `https://cdn-2.uqni.net/users/244/2026/12/${name}` })),
        );

        const pages = await connector._getPages(chapter);

        expect(pages.map((url) => url.split('/').pop())).toEqual([
            '001-327-210516.jpeg',
            '014-67343.jpeg',
            '00.2.jpg',
            '1997-1.jpeg',
        ]);
    });

    it('should put a scrambled page together again with its key, as Soul Scans does', async () => {
        const { connector } = createConnector([
            { image_url: `${BLOGGER}/s1600/001.png`, scramble_data: '2x2:3,0,1,2' },
        ]);

        const [page] = await connector._getPages(chapter);

        expect(payloadOf(page)).toEqual({ url: `${BLOGGER}/s0/001.png`, scramble: '2x2:3,0,1,2' });
    });

    it('should say why a chapter has no pages, with the name of the website', async () => {
        const { connector } = createConnector([], { is_locked: true });
        await expect(connector._getPages(chapter)).rejects.toThrow(
            '"Chapter 77" is locked on Ainz Scans.',
        );
    });

    it('should take the list from the pages of the search, four at a time, with the date of the last update', async () => {
        const requests = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (request) => {
                const url = new URL(request.url);
                requests.push(url);
                const page = Number(url.searchParams.get('page'));
                // the shape of 2026-12-09: the numbers of the pages at the top
                return json({
                    data: [
                        {
                            slug: `comic-${page}`,
                            title: `Comic ${page} Bahasa Indonesia`,
                            updated_at: `2026-12-0${page}T16:37:02.000Z`,
                        },
                    ],
                    page,
                    limit: 100,
                    total: 3,
                    total_pages: 3,
                });
            }),
        );
        const connector = new Ainzscans();
        connector.wait = vi.fn(async () => undefined);

        const mangas = await connector._getMangas();

        expect(mangas).toEqual(
            [1, 2, 3].map((page) => ({
                id: `comic-${page}`,
                title: `Comic ${page}`,
                updated: Date.UTC(2026, 11, page, 16, 37, 2),
            })),
        );
        expect(requests[0].href).toBe(
            'https://api.ainzscans.uk/api/search?type=COMIC&page=1&limit=100&sort=latest&order=desc',
        );
        expect(requests.map((url) => url.searchParams.get('page')).sort()).toEqual(['1', '2', '3']);
    });
});

describe('the domain of Ainz Scans', () => {
    it('should ask the API of the domain of the website, which follows the website when it moves', async () => {
        const { apiOf } = await import('../mjs/connectors/Ainzscans.mjs');
        expect(apiOf('https://v1.ainzscans.uk')).toBe('https://api.ainzscans.uk/api/');
        expect(apiOf('https://v3.ainzscans01.com')).toBe('https://api.ainzscans01.com/api/');
        const connector = new Ainzscans();
        expect(connector.url).toBe('https://v1.ainzscans.uk');
        expect(connector.api).toBe('https://api.ainzscans.uk/api/');
        for (const link of [
            'https://v1.ainzscans.uk/comic/a',
            'https://v3.ainzscans01.com/comic/a',
            'https://ainzscans.net/comic/a',
        ]) {
            expect(connector.canHandleURI(new URL(link))).toBe(true);
        }
        expect(connector.canHandleURI(new URL('https://ainzscans.example.com/comic/a'))).toBe(
            false,
        );
    });
});

// @vitest-environment happy-dom
// MAID (www.maid.my.id, the WordPress theme ZManga): every chapter is a post in the category of its series, so the date of
// the newest post of a category is the last update of its series, which the list of mangas carries. The fake website
// answers with the shapes that the real one had on 2026-12-13.

let MaID = null;

beforeAll(async () => {
    MaID = (await import('../mjs/connectors/MaID.mjs')).default;
});

let requests = null;

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const LIST = `<div class="mangalist-blc"><ul>
    <li class="Manga"><a class="series" href="https://www.maid.my.id/manga/black-clover/">Black Clover</a></li>
    <li class="Manga"><a class="series" href="https://www.maid.my.id/manga/suima-chan-wa-nekashitsuketai/">Suima-chan</a></li>
    <li class="Manga"><a class="series" href="https://www.maid.my.id/manga/blood-lad/">Blood Lad</a></li>
</ul></div>`;

const json = (value, pages = 1) =>
    new Response(JSON.stringify(value), {
        headers: { 'content-type': 'application/json', 'x-wp-totalpages': String(pages) },
    });

// the website: the list page, the categories on two pages, and the posts (newest first) on three pages
function site(posts = {}) {
    requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            const url = new URL(request.url);
            requests.push(url.pathname + url.search);
            if (url.pathname === '/manga-list/') {
                return new Response(LIST, { headers: { 'content-type': 'text/html' } });
            }
            const page = Number(url.searchParams.get('page'));
            if (url.pathname === '/wp-json/wp/v2/categories') {
                return json(
                    page === 1
                        ? [
                              { id: 1, slug: 'black-clover' },
                              { id: 856, slug: 'suima-chan-wa-nekashitsuketai' },
                          ]
                        : [
                              { id: 3, slug: 'blood-lad' },
                              { id: 4, slug: 'not-in-the-list' },
                          ],
                    2,
                );
            }
            if (url.pathname === '/wp-json/wp/v2/posts') {
                return posts[page] instanceof Response ? posts[page] : json(posts[page] || [], 3);
            }
            return new Response('', { status: 404 });
        }),
    );
}

describe('MAID', () => {
    it('should date every series of the list by its newest post, reading the posts only as far as needed', async () => {
        site({
            1: [
                { date_gmt: '2026-12-12T11:03:01', categories: [856] },
                { date_gmt: '2026-12-10T08:00:00', categories: [4] },
                { date_gmt: '2026-12-05T13:15:07', categories: [856] },
            ],
            2: [{ date_gmt: '2026-11-01T00:00:00', categories: [1] }],
            3: [
                { date_gmt: '2020-01-01T00:00:00', categories: [3] },
                { date_gmt: '2019-01-01T00:00:00', categories: [1] },
            ],
        });
        const mangas = await new MaID()._getMangas();
        expect(mangas).toEqual([
            {
                id: '/manga/black-clover/',
                title: 'Black Clover',
                updated: Date.parse('2026-11-01T00:00:00Z'),
            },
            {
                id: '/manga/suima-chan-wa-nekashitsuketai/',
                title: 'Suima-chan',
                updated: Date.parse('2026-12-12T11:03:01Z'),
            },
            {
                id: '/manga/blood-lad/',
                title: 'Blood Lad',
                updated: Date.parse('2020-01-01T00:00:00Z'),
            },
        ]);
        const pages = requests.filter((path) => path.startsWith('/wp-json/wp/v2/posts'));
        expect(
            pages.map((path) => new URLSearchParams(path.split('?')[1]).get('page')).sort(),
        ).toEqual(['1', '2', '3']);
    });

    it('should stop at the last page of the posts when a series has none', async () => {
        site({ 1: [{ date_gmt: '2026-12-12T11:03:01', categories: [856] }] });
        const mangas = await new MaID()._getMangas();
        expect(mangas.map((manga) => manga.updated)).toEqual([
            undefined,
            Date.parse('2026-12-12T11:03:01Z'),
            undefined,
        ]);
        expect(requests.filter((path) => path.startsWith('/wp-json/wp/v2/posts'))).toHaveLength(3);
    });

    it('should keep the list without dates when the REST API fails', async () => {
        site({ 1: new Response('', { status: 500, statusText: 'Server Error' }) });
        const mangas = await new MaID()._getMangas();
        expect(mangas.map((manga) => manga.title)).toEqual([
            'Black Clover',
            'Suima-chan',
            'Blood Lad',
        ]);
        expect(mangas.every((manga) => manga.updated === undefined)).toBe(true);
        expect(console.warn).toHaveBeenCalled();
    });
});

// @vitest-environment happy-dom
// WEBTOON (webtoons.com), as the Webtoons.com extension of Keiyoushi reads it: the episodes of a title from the API of the
// mobile website in one request, the pages from the `#_imageList` of the viewer (the page goes through fetchDOM, which
// turns `<img>` into `<source>`), the cookies of a visitor who confirmed the age and the consent. The answers have the shape
// that the website gave on 2026-12-12 for "Wee" (title 3085) of the Indonesian website.

let LineWebtoonID = null;
let LineWebtoonZH = null;
let DongManManhua = null;
let unescapeEntities = null;

beforeAll(async () => {
    LineWebtoonID = (await import('../mjs/connectors/LineWebtoonID.mjs')).default;
    LineWebtoonZH = (await import('../mjs/connectors/LineWebtoonZH.mjs')).default;
    DongManManhua = (await import('../mjs/connectors/DongManManhua.mjs')).default;
    ({ unescapeEntities } = await import('../mjs/connectors/templates/LineWebtoon.mjs'));
});

let requests = null;

function stubFetch(answer) {
    requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            requests.push(request);
            return answer(new URL(request.url));
        }),
    );
}

beforeEach(() => {
    globalThis.Engine = { Request: { fetchUI: vi.fn() } };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete globalThis.Engine;
});

const json = (value) =>
    new Response(JSON.stringify(value), {
        status: 200,
        headers: { 'content-type': 'application/json' },
    });

const html = (text) =>
    new Response(text, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });

const payloadOf = (uri) =>
    JSON.parse(Buffer.from(new URL(uri).searchParams.get('payload'), 'base64').toString());

function createConnector(Class = LineWebtoonID) {
    const connector = new Class();
    connector.wait = vi.fn(async () => undefined);
    return connector;
}

function chaptersOf(connector, manga) {
    return new Promise((resolve, reject) =>
        connector._getChapterList(manga, (error, chapters) =>
            error ? reject(error) : resolve(chapters),
        ),
    );
}

function pagesOf(connector, chapter) {
    return new Promise((resolve, reject) =>
        connector._getPageList(chapter.manga, chapter, (error, pages) =>
            error ? reject(error) : resolve(pages),
        ),
    );
}

const episode = (episodeNo, episodeTitle) => ({
    episodeNo,
    thumbnail: '/20250725_201/thumb.jpg',
    episodeTitle,
    viewerLink: `/id/slice-of-life/wee/episode-${episodeNo}/viewer?title_no=3085&episode_no=${episodeNo}`,
    exposureDateMillis: 1480950015000,
    displayUp: false,
    hasBgm: false,
});

describe('the episodes of WEBTOON', () => {
    it('should come from the API of the mobile website in one request, the newest first, titled as the list of the website', async () => {
        stubFetch(() =>
            json({
                result: {
                    episodeList: [
                        episode(1, 'Prolog'),
                        episode(2, 'Ep.01 Tom &amp; Jerry&#39;s &quot;day&quot;'),
                        episode(494, 'EPISODE 491'),
                    ],
                    nextCursor: null,
                },
            }),
        );
        const connector = createConnector();
        const chapters = await chaptersOf(connector, {
            id: '/id/slice-of-life/wee/list?title_no=3085',
        });
        expect(chapters).toEqual([
            {
                id: '/id/slice-of-life/wee/episode-494/viewer?title_no=3085&episode_no=494',
                title: '#494 - EPISODE 491',
                language: '',
            },
            {
                id: '/id/slice-of-life/wee/episode-2/viewer?title_no=3085&episode_no=2',
                title: `#2 - Ep.01 Tom & Jerry's "day"`,
                language: '',
            },
            {
                id: '/id/slice-of-life/wee/episode-1/viewer?title_no=3085&episode_no=1',
                title: '#1 - Prolog',
                language: '',
            },
        ]);
        expect(requests).toHaveLength(1);
        const [request] = requests;
        expect(request.url).toBe(
            'https://m.webtoons.com/api/v1/webtoon/3085/episodes?pageSize=99999',
        );
        expect(request.headers.get('x-referer')).toBe('https://m.webtoons.com/');
        expect(request.headers.get('x-cookie')).toBe(
            'ageGatePass=true; locale=id; needGDPR=false; needCCPA=false; pagGDPR=true',
        );
    });

    it.each([
        [
            'a title of canvas',
            '/id/canvas/my-story/list?title_no=304446',
            'https://m.webtoons.com/api/v1/canvas/304446/episodes?pageSize=99999&readingLanguageCode=id',
        ],
        [
            'an address of the old pattern',
            '/episodeList?titleNo=1049',
            'https://m.webtoons.com/api/v1/webtoon/1049/episodes?pageSize=99999',
        ],
        [
            'an address of canvas of the old pattern',
            '/challenge/episodeList?titleNo=304446',
            'https://m.webtoons.com/api/v1/canvas/304446/episodes?pageSize=99999&readingLanguageCode=id',
        ],
    ])('should ask the API for %s', async (_, id, expected) => {
        stubFetch(() => json({ result: { episodeList: [] } }));
        await chaptersOf(createConnector(), { id });
        expect(requests[0].url).toBe(expected);
    });

    it('should name the Chinese language of the website as the API and the cookie do', async () => {
        stubFetch(() => json({ result: { episodeList: [] } }));
        await chaptersOf(createConnector(LineWebtoonZH), {
            id: '/zh/canvas/story/list?title_no=7',
        });
        expect(requests[0].url).toBe(
            'https://m.webtoons.com/api/v1/canvas/7/episodes?pageSize=99999&readingLanguageCode=zh-hant',
        );
        expect(requests[0].headers.get('x-cookie')).toContain('locale=zh_TW');
    });

    it('should say which address names no title', async () => {
        stubFetch(() => json({}));
        await expect(chaptersOf(createConnector(), { id: '/id/drama/x/list' })).rejects.toThrow(
            'The address "/id/drama/x/list" names no title of Line Webtoon (Indonesian)!',
        );
    });

    it('should keep the pages of its own list on DongMan Manhua, which has no such API', async () => {
        stubFetch((url) =>
            html(
                url.searchParams.get('page') === '1'
                    ? `<div class="detail_body"><div class="detail_lst"><ul><li><a href="https://www.dongmanmanhua.cn/a/b/c/viewer?title_no=1&episode_no=2"><span class="tx">#2</span><span class="subj"><span>第2话</span></span></a></li></ul></div></div>`
                    : '<div class="detail_body"><div class="detail_lst"><ul></ul></div></div>',
            ),
        );
        const chapters = await chaptersOf(createConnector(DongManManhua), {
            id: '/a/b/list?title_no=1',
        });
        expect(chapters).toEqual([
            { id: '/a/b/c/viewer?title_no=1&episode_no=2', title: '#2 - 第2话', language: '' },
        ]);
        expect(
            requests.every((request) => request.url.startsWith('https://www.dongmanmanhua.cn/')),
        ).toBe(true);
    });
});

describe('the pages of WEBTOON', () => {
    const chapter = {
        id: '/id/slice-of-life/wee/episode-491/viewer?title_no=3085&episode_no=494',
        manga: { id: '/id/slice-of-life/wee/list?title_no=3085' },
    };

    const VIEWER = `
        <html><body><div class="viewer_lst"><div class="viewer_img _img_viewer_area" id="_imageList">
            <img src="https://webtoon-phinf.pstatic.net/a/1.png?type=opti" class="_images" data-url="https://webtoon-phinf.pstatic.net/a/1.png?type=opti" alt="image">
            <img src="https://webtoon-phinf.pstatic.net/a/2.jpg?type=q90" class="_images" data-url="https://webtoon-phinf.pstatic.net/a/2.jpg?type=q90" alt="image">
        </div></div>
        <div class="others"><img data-url="https://webtoon-phinf.pstatic.net/thumb.jpg?type=f160_151"></div>
        </body></html>`;

    it('should take the images of the list of the viewer, without opening a window', async () => {
        stubFetch(() => html(VIEWER));
        const pages = await pagesOf(createConnector(), chapter);
        expect(pages.map(payloadOf)).toEqual([
            'https://webtoon-phinf.pstatic.net/a/1.png?type=opti',
            'https://webtoon-phinf.pstatic.net/a/2.jpg?type=q90',
        ]);
        expect(Engine.Request.fetchUI).not.toHaveBeenCalled();
        expect(requests[0].url).toBe(`https://www.webtoons.com${chapter.id}`);
        expect(requests[0].headers.get('x-referer')).toBe('https://www.webtoons.com/');
        expect(requests[0].headers.get('x-cookie')).toContain('ageGatePass=true');
    });

    it('should read a viewer without a list of images (a motion toon) in a window, as before', async () => {
        stubFetch(() =>
            html('<html><body><div id="ozViewer"><div class="oz-pages"></div></div></body></html>'),
        );
        Engine.Request.fetchUI.mockResolvedValue(['https://webtoon-phinf.pstatic.net/m/1.png']);
        const pages = await pagesOf(createConnector(), chapter);
        expect(Engine.Request.fetchUI).toHaveBeenCalledTimes(1);
        expect(Engine.Request.fetchUI.mock.calls[0][0].url).toBe(
            `https://www.webtoons.com${chapter.id}`,
        );
        expect(pages.map(payloadOf)).toEqual(['https://webtoon-phinf.pstatic.net/m/1.png']);
    });
});

describe('the titles of the API', () => {
    it.each([
        ['Tom &amp; Jerry', 'Tom & Jerry'],
        ['&lt;b&gt; &quot;x&quot; &apos;y&apos;', `<b> "x" 'y'`],
        ['It&#39;s &#x2665; &#9733;', "It's ♥ ★"],
        ['Plain title', 'Plain title'],
        ['&unknown; stays', '&unknown; stays'],
    ])('should read %s as %s', (text, expected) => {
        expect(unescapeEntities(text)).toBe(expected);
    });
});

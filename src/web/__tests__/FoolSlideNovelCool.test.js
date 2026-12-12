// @vitest-environment happy-dom
// The FoOlSlide readers of the fansubs and NovelCool, read as the extensions of Keiyoushi read them: the directory of
// FoOlSlide page by page (`/directory/{page}/`) until a page has no link to the next one, the page of a manga and of a
// chapter asked for with the answer to the question for adult content; NovelCool's chapters of images that lead through a
// page to choose the image server from to a script that names all images. Hasta Team moved to PizzaReader.

let LoliVault = null;
let NoraNoFansub = null;
let NovelCoolIT = null;
let HastaTeam = null;

beforeAll(async () => {
    LoliVault = (await import('../mjs/connectors/LoliVault.mjs')).default;
    NoraNoFansub = (await import('../mjs/connectors/NoraNoFansub.mjs')).default;
    NovelCoolIT = (await import('../mjs/connectors/NovelCoolIT.mjs')).default;
    HastaTeam = (await import('../mjs/connectors/HastaTeam.mjs')).default;
});

let requests = null;

beforeEach(() => {
    globalThis.Engine = {
        Settings: { save: vi.fn(), addEventListener: vi.fn() },
        Storage: { sanatizePath: (path) => path },
    };
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete globalThis.Engine;
});

// the website: `answer(url, request)` gives the body of a page, or `{ body, url, type }` for a page that was led elsewhere
function site(answer) {
    requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            requests.push(request);
            const result = await answer(new URL(request.url), request);
            const { body, url, type } =
                typeof result === 'string' ? { body: result, url: request.url } : result;
            const response = new Response(body, {
                headers: { 'content-type': type || 'text/html; charset=utf-8' },
            });
            Object.defineProperty(response, 'url', { value: url || request.url });
            return response;
        }),
    );
}

function payloadOf(uri) {
    return JSON.parse(atob(new URL(uri).searchParams.get('payload')));
}

describe('a FoOlSlide reader', () => {
    const group = (slug, title, host = 'https://lector.lolivault.net') =>
        `<div class="group"><a href="${host}/series/${slug}/"><img src="t.jpg"></a><div class="title"><a href="${host}/series/${slug}/" title="${title}">${title}</a></div><div class="element"><div class="title"><a href="${host}/read/${slug}/es/0/1/" title="Capítulo 1">Capítulo 1</a></div></div></div>`;

    it('should read the directory page by page until the last one', async () => {
        site((url) => {
            const page = Number(url.pathname.match(/\/directory\/(\d+)\/$/)[1]);
            return `<div class="list">${group(`s-${page}`, `Serie ${page}`)}</div>${
                page < 3
                    ? '<div class="prevnext"><div class="next"><a href="#">Siguiente</a></div></div>'
                    : ''
            }`;
        });
        expect(await new LoliVault()._getMangas()).toEqual([
            { id: '/series/s-1/', title: 'Serie 1' },
            { id: '/series/s-2/', title: 'Serie 2' },
            { id: '/series/s-3/', title: 'Serie 3' },
        ]);
        expect(requests.map((request) => request.url)).toEqual([
            'https://lector.lolivault.net/directory/1/',
            'https://lector.lolivault.net/directory/2/',
            'https://lector.lolivault.net/directory/3/',
        ]);
    });

    it('should stop at a page that only repeats the titles before it', async () => {
        site(
            () =>
                `<div class="list">${group('same', 'Same', 'https://www.noranofansub.com/lector')}</div><div class="next"><a href="#">Next</a></div>`,
        );
        expect(await new NoraNoFansub()._getMangas()).toEqual([
            { id: '/lector/series/same/', title: 'Same' },
        ]);
        expect(requests.map((request) => request.url)).toEqual([
            'https://www.noranofansub.com/lector/directory/1/',
            'https://www.noranofansub.com/lector/directory/2/',
        ]);
    });

    it('should answer the question for adult content for the chapters and the pages', async () => {
        site((url) =>
            url.pathname.startsWith('/series/')
                ? `<div class="list"><div class="group"><div class="element"><div class="title"><a href="https://lector.lolivault.net/read/x/es/0/2/" title="Capítulo 2">Capítulo 2</a></div></div></div>
                   <div class="element"><div class="title"><a href="https://lector.lolivault.net/read/x/es/0/1/" title="Capítulo 1">Capítulo 1</a></div></div></div>`
                : '<script>var pages = [{"url":"https://lector.lolivault.net/content/1.jpg"},{"url":"content/2.jpg"}];</script>',
        );
        const connector = new LoliVault();
        const chapters = await connector._getChapters({ id: '/series/x/' });
        expect(chapters).toEqual([
            { id: '/read/x/es/0/2/', title: 'Capítulo 2', language: 'spanish' },
            { id: '/read/x/es/0/1/', title: 'Capítulo 1', language: 'spanish' },
        ]);
        expect(await connector._getPages(chapters[0])).toEqual([
            'https://lector.lolivault.net/content/1.jpg',
            'https://lector.lolivault.net/read/x/es/0/2/content/2.jpg',
        ]);
        for (const request of requests) {
            expect(request.method).toBe('POST');
            expect(await request.clone().text()).toBe('adult=true');
            expect(request.headers.get('x-origin')).toBe('https://lector.lolivault.net');
        }
    });
});

describe('NovelCool', () => {
    it('should read the pages of the list a few at a time, until the website leads past the last one', async () => {
        site((url) => {
            const page = Number(url.pathname.match(/index_(\d+)\.html$/)[1]);
            if (page > 5) {
                return { body: '<p>home</p>', url: 'https://it.novelcool.com/' };
            }
            return `<div class="book-list"><div class="book-info"><a href="https://it.novelcool.com/novel/N-${page}.html" title=" Novel ${page} ">N</a></div></div>`;
        });
        const connector = new NovelCoolIT();
        // the pace of the requests is not waited for
        connector.wait = async () => undefined;
        const mangas = await connector._getMangas();
        expect(mangas).toEqual(
            [1, 2, 3, 4, 5].map((page) => ({
                id: `/novel/N-${page}.html`,
                title: `Novel ${page}`,
            })),
        );
        expect(requests).toHaveLength(8);
    });

    it('should take all images of a chapter from the script of the image server it leads to', async () => {
        site((url) => {
            if (url.hostname === 'it.novelcool.com') {
                // the chapter leads to a page of another website, which sends the reader on with a script
                return {
                    body: '<script>window.location.href = "/choose/1";</script>',
                    url: 'https://partner.example/start/1',
                };
            }
            if (url.pathname === '/choose/1') {
                return '<a class="vision-button" href="https://images.example/read/1">Server 1</a>';
            }
            return `<script>var reader = { all_imgs_url: ["https:\\/\\/images.example\\/1.webp", 'https://images.example/2.webp',], next: 1 };</script>`;
        });
        const pages = await new NovelCoolIT()._getPages({ id: '/chapter/1-Uno/123/' });
        expect(pages.map(payloadOf)).toEqual([
            { image: 'https://images.example/1.webp' },
            { image: 'https://images.example/2.webp' },
        ]);
        expect(requests.map((request) => request.url)).toEqual([
            'https://it.novelcool.com/chapter/1-Uno/123/',
            'https://partner.example/choose/1',
            'https://images.example/read/1',
        ]);
        expect(requests[1].headers.get('x-referer')).toBe('https://partner.example/start/1');
        expect(requests[2].headers.get('x-referer')).toBe('https://partner.example/choose/1');
    });

    it('should take the image of each page of the website when the chapter has no such script', async () => {
        site((url) => {
            if (url.pathname.endsWith('-2.html')) {
                return '<img class="mangaread-manga-pic" src="/files/2.jpg">';
            }
            if (url.pathname.startsWith('/chapter/')) {
                return '<div class="mangaread-pagenav"><select class="sl-page"><option value="https://it.novelcool.com/chapter/1-Uno/123-2.html">2</option></select></div>';
            }
            return { body: 'image', type: 'image/jpeg' };
        });
        const connector = new NovelCoolIT();
        const [page] = await connector._getPages({ id: '/chapter/1-Uno/123/' });
        expect(payloadOf(page)).toBe('https://it.novelcool.com/chapter/1-Uno/123-2.html');
        const image = await connector._handleConnectorURI(payloadOf(page));
        expect(image.mimeType).toBe('image/jpeg');
        const last = requests[requests.length - 1];
        expect(last.url).toBe('https://it.novelcool.com/files/2.jpg');
        expect(last.headers.get('x-referer')).toBe('https://it.novelcool.com/');
    });

    it('should take the text of a chapter of a novel', async () => {
        const fetchNovel = vi.fn(async () => 'novel');
        globalThis.Engine.Request = { fetchNovel };
        site(
            () =>
                '<p class="chapter-start-mark">Capitolo 1</p><script>window.location.href = "/x";</script>',
        );
        expect(await new NovelCoolIT()._getPages({ id: '/chapter/novel/1/' })).toEqual(['novel']);
        expect(requests).toHaveLength(1);
    });
});

describe('Hasta Team', () => {
    it('should read the API of PizzaReader and ask for its images with https', async () => {
        site((url) => {
            if (url.pathname === '/api/comics') {
                return {
                    body: JSON.stringify({ comics: [{ slug: 'x', title: 'X' }] }),
                    type: 'application/json',
                };
            }
            if (url.pathname === '/api/comics/x') {
                return {
                    body: JSON.stringify({
                        comic: {
                            chapters: [{ url: '/read/x/it/vol/1/ch/2', full_title: 'Cap. 2' }],
                        },
                    }),
                    type: 'application/json',
                };
            }
            return {
                body: JSON.stringify({
                    chapter: { pages: ['http://reader.hastateam.com/storage/1.jpg'] },
                }),
                type: 'application/json',
            };
        });
        const connector = new HastaTeam();
        expect(await connector._getMangas()).toEqual([{ id: 'x', title: 'X' }]);
        const [chapter] = await connector._getChapters({ id: 'x' });
        expect(chapter.id).toBe('/read/x/it/vol/1/ch/2');
        const [page] = await connector._getPages(chapter);
        expect(payloadOf(page)).toEqual({
            url: 'https://reader.hastateam.com/storage/1.jpg',
            referer: 'https://reader.hastateam.com/',
        });
    });
});

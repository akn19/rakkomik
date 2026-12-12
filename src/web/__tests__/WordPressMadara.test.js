// @vitest-environment happy-dom
// The Madara theme as the multisrc of Keiyoushi reads it (lib-multisrc/madara): the list through admin-ajax.php or from
// the pages of the directory, the chapters from the page of a manga or from one of the chapter endpoints, the images
// from the reader or from the script of WP Manga Chapter Protector. The pages go through fetchDOM as in the
// application, where every `img` becomes a `source`.

let WordPressMadara = null;
let opensslAesEncrypt = null;
let base64ToBytes = null;
let bytesToHex = null;
let bytesToBase64 = null;

beforeAll(async () => {
    WordPressMadara = (await import('../mjs/connectors/templates/WordPressMadara.mjs')).default;
    ({ opensslAesEncrypt, base64ToBytes, bytesToHex, bytesToBase64 } =
        await import('../mjs/engine/Crypto.mjs'));
});

let requests = null;

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

// the website: `answer(request)` gives the body of a page, or a Response
function site(answer) {
    requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            const body = request.method === 'POST' ? await request.clone().text() : '';
            requests.push({
                url: request.url,
                method: request.method,
                body,
                headers: request.headers,
            });
            const result = await answer(new URL(request.url), new URLSearchParams(body), request);
            return result instanceof Response
                ? result
                : new Response(`<html><body>${result}</body></html>`, {
                      headers: { 'content-type': 'text/html; charset=utf-8' },
                  });
        }),
    );
}

function connector(properties = {}) {
    const instance = new WordPressMadara();
    instance.url = 'https://madara.example';
    return Object.assign(instance, properties);
}

const entry = (slug, title) =>
    `<div class="page-item-detail manga"><div class="item-thumb" data-post-id="1"><a href="https://madara.example/manga/${slug}/"><img src="c.jpg"></a></div>
     <div class="item-summary"><div class="post-title font-title"><h3 class="h5"><span class="manga-title-badges hot">HOT</span><a href="https://madara.example/manga/${slug}/">${title}</a></h3></div></div></div>`;

describe('the list of mangas', () => {
    it('should read the archive of admin-ajax.php page by page, as the scripts of the theme ask for it', async () => {
        site((url, form) => {
            const page = Number(form.get('page'));
            return page < 2 ? entry(`m-${page}`, `M ${page}`) : '';
        });
        expect(await connector()._getMangas()).toEqual([
            { id: '/manga/m-0/', title: 'M 0' },
            { id: '/manga/m-1/', title: 'M 1' },
        ]);
        expect(requests.map((request) => request.url)).toEqual(
            Array(3).fill('https://madara.example/wp-admin/admin-ajax.php'),
        );
        const form = new URLSearchParams(requests[1].body);
        expect(Object.fromEntries(form)).toMatchObject({
            action: 'madara_load_more',
            page: '1',
            template: 'madara-core/content/content-archive',
            'vars[paged]': '1',
            'vars[template]': 'archive',
            'vars[post_type]': 'wp-manga',
            'vars[post_status]': 'publish',
        });
        expect(requests[0].headers.get('x-requested-with')).toBe('XMLHttpRequest');
        expect(requests[0].headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    });

    it('should take the title links of other layouts of the archive', async () => {
        site((url, form) =>
            form.get('page') === '0'
                ? `<div class="page-item-detail"><div class="post-title"><h2><a href="/manga/a/">A</a></h2></div></div>
                   <div class="manga__item"><div class="post-title"><a href="/manga/b/">B</a></div></div>`
                : '',
        );
        expect(await connector()._getMangas()).toEqual([
            { id: '/manga/a/', title: 'A' },
            { id: '/manga/b/', title: 'B' },
        ]);
    });

    it('should end when the website answers every page with the same mangas', async () => {
        site(() => entry('same', 'Same'));
        expect(await connector()._getMangas()).toEqual([{ id: '/manga/same/', title: 'Same' }]);
        expect(requests).toHaveLength(3);
    });

    it('should read the pages of the directory of the website in archive mode', async () => {
        site((url) => {
            const page = Number((url.pathname.match(/\/page\/(\d+)\/$/) || [0, 1])[1]);
            return page < 3
                ? entry(`d-${page}`, `D ${page}`)
                : new Response('<html><body>Not found</body></html>', {
                      status: 404,
                      headers: { 'content-type': 'text/html' },
                  });
        });
        const mangas = await connector({
            listMode: 'archive',
            mangaSubString: 'webtoon',
        })._getMangas();
        expect(mangas.map((manga) => manga.id)).toEqual(['/manga/d-1/', '/manga/d-2/']);
        expect(requests.map((request) => request.url)).toEqual([
            'https://madara.example/webtoon/?m_orderby=alphabet',
            'https://madara.example/webtoon/page/2/?m_orderby=alphabet',
            'https://madara.example/webtoon/page/3/?m_orderby=alphabet',
        ]);
    });
});

const payload = (uri) => JSON.parse(atob(new URL(uri).searchParams.get('payload'))).url;

const chapterList = (...numbers) =>
    `<ul class="main version-chap">${numbers
        .map(
            (number) =>
                `<li class="wp-manga-chapter"><a href="https://madara.example/manga/x/chapter-${number}/">Chapter ${number}</a>
                 <span class="chapter-release-date"><a href="https://madara.example/manga/x/chapter-${number}/" title="2 days ago" class="c-new-tag">new</a></span></li>`,
        )
        .join('')}</ul>`;

describe('the list of chapters', () => {
    const manga = { id: '/manga/x/', title: 'X' };

    it('should take the chapters on the page of the manga, without the locked ones', async () => {
        site(
            () =>
                `<div id="manga-chapters-holder" data-id="77">${chapterList(2, 1)}
                 <ul><li class="wp-manga-chapter premium"><a href="#">Chapter 3</a></li></ul></div>`,
        );
        expect(await connector()._getChapters(manga)).toEqual([
            { id: '/manga/x/chapter-2/', title: 'Chapter 2', language: '' },
            { id: '/manga/x/chapter-1/', title: 'Chapter 1', language: '' },
        ]);
        expect(requests).toHaveLength(1);
    });

    it('should ask the chapters endpoint when the page loads its chapters later, the old one when that fails', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        site((url, form) => {
            if (url.pathname === '/manga/x/') {
                return '<div id="manga-chapters-holder" data-id="77"></div>';
            }
            if (url.pathname === '/manga/x/ajax/chapters/') {
                return new Response('', { status: 400 });
            }
            return form.get('action') === 'manga_get_chapters' && form.get('manga') === '77'
                ? chapterList(1)
                : '';
        });
        expect(await connector()._getChapters(manga)).toEqual([
            { id: '/manga/x/chapter-1/', title: 'Chapter 1', language: '' },
        ]);
        expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
            'GET https://madara.example/manga/x/',
            'POST https://madara.example/manga/x/ajax/chapters/',
            'POST https://madara.example/wp-admin/admin-ajax.php',
        ]);
    });

    it('should go straight to the chapters endpoint in ajax mode', async () => {
        site(() => chapterList(5));
        const chapters = await connector({ chapterMode: 'ajax' })._getChapters({
            id: '/manga/x',
            title: 'X',
        });
        expect(chapters.map((chapter) => chapter.id)).toEqual(['/manga/x/chapter-5/']);
        expect(requests[0].url).toBe('https://madara.example/manga/x/ajax/chapters/');
        expect(requests[0].headers.get('x-referer')).toBe('https://madara.example/manga/x');
    });

    it('should read the chapters endpoint page by page until a page is missing', async () => {
        site((url) => {
            const page = Number(url.searchParams.get('t'));
            return page < 3
                ? chapterList(2 * page, 2 * page - 1)
                : new Response('', { status: 404 });
        });
        const chapters = await connector({ chapterMode: 'ajax-paginated' })._getChapters(manga);
        expect(chapters.map((chapter) => chapter.title)).toEqual([
            'Chapter 2',
            'Chapter 1',
            'Chapter 4',
            'Chapter 3',
        ]);
    });

    it('should send the post id of the manga to admin-ajax.php in the admin-ajax modes', async () => {
        site((url, form) => {
            if (url.pathname === '/manga/x/') {
                return '<input type="hidden" class="rating-post-id" value="42">';
            }
            return new Response(
                JSON.stringify({
                    data:
                        form.get('manga_id') === '42'
                            ? { html: chapterList(9) }
                            : { message: 'no' },
                }),
                { headers: { 'content-type': 'application/json' } },
            );
        });
        const chapters = await connector({ chapterMode: 'admin-ajax-json' })._getChapters(manga);
        expect(chapters.map((chapter) => chapter.id)).toEqual(['/manga/x/chapter-9/']);
        expect(Object.fromEntries(new URLSearchParams(requests[1].body))).toEqual({
            action: 'wp-manga-get-chapters',
            manga_id: '42',
            offset: '0',
        });
    });
});

describe('the images of a chapter', () => {
    it('should take the lazy loaded images, and ask for the list style only when the reader shows one image at a time', async () => {
        site((url) =>
            url.searchParams.get('style') === 'list'
                ? `<div class="reading-content">
                     <div class="page-break"><img data-src=" https://cdn.example/1.jpg " src="data:image/gif;base64,R0lGOD"></div>
                     <div class="page-break"><img srcset="https://cdn.example/2-300.jpg 300w, https://cdn.example/2.jpg 1200w"></div>
                     <div class="page-break"><img src="https://i0.wp.com/madara.example/3.jpg"></div></div>`
                : '<select id="single-pager"></select><div class="page-break"><img src="https://cdn.example/1.jpg"></div>',
        );
        const pages = await connector()._getPages({ id: '/manga/x/chapter-1/' });
        expect(pages.map(payload)).toEqual([
            'https://cdn.example/1.jpg',
            'https://cdn.example/2.jpg',
            'https://madara.example/3.jpg',
        ]);
        expect(requests.map((request) => request.url)).toEqual([
            'https://madara.example/manga/x/chapter-1/',
            'https://madara.example/manga/x/chapter-1/?style=list',
        ]);
    });

    it('should take the images that WP Manga Chapter Protector encrypts', async () => {
        const images = ['https://cdn.example/a.jpg', 'https://cdn.example/b.jpg'];
        const password = 'n0nce';
        // CryptoJS (OpenSSL format): "Salted__", the salt, the cipher text, of the list as JSON in a JSON string
        const sealed = base64ToBytes(
            await opensslAesEncrypt(JSON.stringify(JSON.stringify(images)), password),
        );
        const data = JSON.stringify({
            ct: bytesToBase64(sealed.slice(16)),
            iv: '00',
            s: bytesToHex(sealed.slice(8, 16)),
        }).replace(/\//g, '\\/');
        const script = `var wpmangaprotectornonce='${password}';var chapter_data='${data}';`;
        site(
            () =>
                `<script id="chapter-protector-data" src="data:text/javascript;base64,${btoa(script)}"></script>`,
        );
        const pages = await connector()._getPages({ id: '/manga/x/chapter-1/' });
        expect(pages.map(payload)).toEqual(images);
    });

    it('should tell when the chapter needs an account', async () => {
        site(() => '<div class="content-blocked login-required">Login</div>');
        await expect(connector()._getPages({ id: '/manga/x/chapter-1/' })).rejects.toThrow(
            /needs an account/,
        );
    });
});

describe('connectors of the theme', () => {
    const load = async (name) => new (await import(`../mjs/connectors/${name}.mjs`)).default();

    it('should lead the mangas and chapters that Toonily had under /webtoon/ to /serie/', async () => {
        site((url) =>
            url.pathname === '/serie/x/ajax/chapters/'
                ? chapterList(1)
                : '<div class="page-break"><img src="https://cdn.example/1.jpg"></div>',
        );
        const toonily = await load('Toonily');
        const chapters = await toonily._getChapters({ id: '/webtoon/x/', title: 'X' });
        // the chapters of the list of the test are on another website
        expect(chapters.map((chapter) => chapter.id)).toEqual([
            'https://madara.example/manga/x/chapter-1/',
        ]);
        await toonily._getPages({ id: '/webtoon/x/chapter-1/' });
        expect(requests.map((request) => request.url)).toEqual([
            'https://toonily.com/serie/x/ajax/chapters/',
            'https://toonily.com/serie/x/chapter-1/',
        ]);
        expect(requests[0].headers.get('x-cookie')).toBe('toonily-mature=1');
    });

    it('should take the chapters of DragonTranslation from the JSON on the page of a manga', async () => {
        site(
            () =>
                `<script type="application/json">{"mangaId":5,"items":[{"name":"Capítulo 2","url":"https://dragontranslation.org/manga/x/capitulo-2/","ago":"hoy"}]}</script>`,
        );
        const chapters = await (await load('DragonTranslation'))._getChapters({ id: '/manga/x/' });
        expect(chapters).toEqual([{ id: '/manga/x/capitulo-2/', title: 'Capítulo 2' }]);
    });

    it('should keep the ids of the mangas of DoujinZa without the trailing slash', async () => {
        site((url, form) => (form.get('page') === '0' ? entry('x', 'X') : ''));
        const doujinza = await load('DoujinZa');
        doujinza.url = 'https://madara.example';
        expect(await doujinza._getMangas()).toEqual([{ id: '/manga/x', title: 'X' }]);
    });

    it('should take the images that the canvases of Hunters Scan name', async () => {
        site(
            () =>
                '<canvas class="protected-chapter-canvas" data-page-url="http://img.example/1.webp"></canvas>',
        );
        const pages = await (await load('HunterScan'))._getPages({ id: '/read/x/chapter-1/' });
        expect(pages.map(payload)).toEqual(['https://img.example/1.webp']);
    });

    it('should take the chapters of AllPornComic with the name of the chapter only', async () => {
        site(
            () =>
                '<ul><li class="wp-manga-chapter"><div class="mdr-ct"><a href="/porncomic/x/part-1/"><span class="mdr-ct-name">Part 1</span><span class="mdr-ct-date">May 1</span></a></div></li></ul>',
        );
        const chapters = await (
            await load('AllPornComic')
        )._getChapters({
            id: '/porncomic/x/',
            title: 'X',
        });
        expect(chapters).toEqual([{ id: '/porncomic/x/part-1/', title: 'Part 1', language: '' }]);
    });
});

// @vitest-environment happy-dom
// Softkomik (softkomik.app), as the Softkomik extension of Keiyoushi reads it: the library from the data of Next.js, the
// chapters from the links of the page of a manga, the data of a chapter encrypted the way of CryptoJS (here with
// opensslAesEncrypt of the engine), and the images from two hosts that give an image of their own (/baca-image.jpeg) to a
// request that they refuse. The shapes are the ones that the website had on 2026-12-12.

const KEY = 'nYTInq9MwR4pWa8yeXtu/2iO3t9nGP65WHpWEvqpEdU=';

let Softkomik = null;
let chapterNumberOf = null;
let nextDataOf = null;
let opensslAesEncrypt = null;
let EventListeners = null;

beforeAll(async () => {
    ({
        default: Softkomik,
        chapterNumberOf,
        nextDataOf,
    } = await import('../mjs/connectors/Softkomik.mjs'));
    ({ opensslAesEncrypt } = await import('../mjs/engine/Crypto.mjs'));
    EventListeners = (await import('../mjs/engine/Enums.mjs')).default.EventListener;
});

let requests = null;

beforeEach(() => {
    globalThis.Engine = {
        Settings: { addEventListener: vi.fn(), save: vi.fn() },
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

// the website: `answer(url)` gives the answer of a request (a Response, an object as JSON, or a page)
function site(answer) {
    requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            requests.push(request);
            const value = await answer(new URL(request.url), request);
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

// a page of Next.js with the given page props (and build)
const page = (pageProps, body = '', buildId = 'BUILD1') =>
    `<html><body>${body}<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: { pageProps },
        page: '/x',
        buildId,
    })}</script></body></html>`;

const encrypted = async (value, key = KEY) => ({
    _stk: await opensslAesEncrypt(JSON.stringify(value), key),
});

// the answer of an image host, which says where it came from (a redirect to the image of refusal ends there)
function image(url, status = 200, type = 'image/webp') {
    const response = new Response(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
        {
            status,
            headers: { 'content-type': type },
        },
    );
    Object.defineProperty(response, 'url', { value: url });
    return response;
}

const libraryOf = (page, maxPage, titles) => ({
    data: titles.map((title) => ({
        title,
        title_slug: `${title.toLowerCase().replace(/\s+/g, '-')}-bahasa-indonesia`,
        updated_at: '2026-12-09T17:10:27.283Z',
    })),
    page,
    maxPage,
});

describe('the library of Softkomik', () => {
    it('should read the first page, then the others from the data route of Next.js, with the dates', async () => {
        site((url) => {
            if (url.pathname === '/komik/library') {
                return page({ libData: libraryOf(1, 3, ['Mesin nano']) });
            }
            const number = Number(url.searchParams.get('page'));
            return {
                pageProps: { libData: libraryOf(number, 3, [`Title ${number}`, 'Mesin nano']) },
            };
        });
        const mangas = await new Softkomik()._getMangas();
        expect(mangas).toEqual([
            {
                id: '/mesin-nano-bahasa-indonesia',
                title: 'Mesin nano',
                updated: Date.parse('2026-12-09T17:10:27.283Z'),
            },
            {
                id: '/title-2-bahasa-indonesia',
                title: 'Title 2',
                updated: Date.parse('2026-12-09T17:10:27.283Z'),
            },
            {
                id: '/title-3-bahasa-indonesia',
                title: 'Title 3',
                updated: Date.parse('2026-12-09T17:10:27.283Z'),
            },
        ]);
        expect(
            requests.map((request) => new URL(request.url).pathname + new URL(request.url).search),
        ).toEqual([
            '/komik/library?page=1',
            '/_next/data/BUILD1/komik/library.json?page=2',
            '/_next/data/BUILD1/komik/library.json?page=3',
        ]);
    });

    it('should read a page of the website itself when the data route is gone (a new build)', async () => {
        site((url) => {
            if (url.pathname.startsWith('/_next/')) {
                return new Response('', { status: 404, statusText: 'Not Found' });
            }
            const number = Number(url.searchParams.get('page'));
            return page({ libData: libraryOf(number, 2, [`Title ${number}`]) });
        });
        const mangas = await new Softkomik()._getMangas();
        expect(mangas.map((manga) => manga.title)).toEqual(['Title 1', 'Title 2']);
    });
});

describe('a manga of Softkomik', () => {
    it('should take its title from the encrypted data of its page', async () => {
        site(async () =>
            page({ ...(await encrypted({ data: { title: ' Lookism ' } })), isPremium: false }),
        );
        const manga = await new Softkomik()._getMangaFromURI(
            new URL('https://softkomik.app/lookism-bahasa-indonesia'),
        );
        expect([manga.id, manga.title]).toEqual(['/lookism-bahasa-indonesia', 'Lookism']);
    });

    it('should take the data of the mirror, which is not encrypted, as it is', async () => {
        site(() => page({ data: { title: 'Lookism' } }));
        const connector = new Softkomik();
        expect(
            connector.canHandleURI(new URL('https://v2.softkomik.online/lookism-bahasa-indonesia')),
        ).toBe(true);
        const manga = await connector._getMangaFromURI(
            new URL('https://v2.softkomik.online/lookism-bahasa-indonesia'),
        );
        expect(manga.title).toBe('Lookism');
        // the address of the setting is asked
        expect(requests[0].url).toBe('https://softkomik.app/lookism-bahasa-indonesia');
    });

    it('should say so when the website changed its key', async () => {
        site(async () => page(await encrypted({ data: { title: 'Lookism' } }, 'another key')));
        await expect(
            new Softkomik()._getMangaFromURI(
                new URL('https://softkomik.app/lookism-bahasa-indonesia'),
            ),
        ).rejects.toThrow(/could not be decrypted, the website changed its key/);
    });

    // one time in 256 the padding is right by chance, and the wrong key decrypts the data to garbage
    it('should say so as well when the data decrypts to something that is no JSON', async () => {
        site(async () => page({ _stk: await opensslAesEncrypt('\ufffd%\ufffd', KEY) }));
        await expect(
            new Softkomik()._getMangaFromURI(
                new URL('https://softkomik.app/lookism-bahasa-indonesia'),
            ),
        ).rejects.toThrow(/could not be decrypted, the website changed its key/);
    });

    it('should not take a page of the website for a manga', async () => {
        site(() => page({}));
        await expect(
            new Softkomik()._getMangaFromURI(new URL('https://softkomik.app/komik/library')),
        ).rejects.toThrow('is no manga of Softkomik');
    });

    it('should list each chapter once, the newest first, named by its number', async () => {
        site(() =>
            page(
                { _stk: 'unused' },
                `<a href="/lookism-bahasa-indonesia/chapter/638">Chapter 638</a>
                <a href="/lookism-bahasa-indonesia/chapter/001">Chapter Awal Chapter 1</a>
                <ul>
                    <li><a href="/lookism-bahasa-indonesia/chapter/638"><span>Chapter</span> 638</a></li>
                    <li><a href="/lookism-bahasa-indonesia/chapter/012.5">Chapter 12.5</a></li>
                    <li><a href="/lookism-bahasa-indonesia/chapter/002">Chapter 2</a></li>
                    <li><a href="/lookism-bahasa-indonesia/chapter/001">Chapter 1</a></li>
                </ul>
                <a href="/other-bahasa-indonesia/chapter/9">Another manga</a>`,
            ),
        );
        const chapters = await new Softkomik()._getChapters({
            id: '/lookism-bahasa-indonesia',
            title: 'Lookism',
        });
        expect(chapters).toEqual([
            { id: '/lookism-bahasa-indonesia/chapter/638', title: 'Chapter 638' },
            { id: '/lookism-bahasa-indonesia/chapter/012.5', title: 'Chapter 12.5' },
            { id: '/lookism-bahasa-indonesia/chapter/002', title: 'Chapter 2' },
            { id: '/lookism-bahasa-indonesia/chapter/001', title: 'Chapter 1' },
        ]);
    });
});

describe('the pages of Softkomik', () => {
    const chapter = { id: '/lookism-bahasa-indonesia/chapter/638', title: 'Chapter 638' };
    const payloadOf = (uri) =>
        JSON.parse(Buffer.from(new URL(uri).searchParams.get('payload'), 'base64').toString());
    const IMAGES = [
        'new-filee/lookism/chapter-638/softkomik-0.webp',
        '/new-filee/lookism/chapter-638/softkomik-1.webp',
    ];

    it.each([
        ['the second host', { storageInter2: true }, 'https://image.komik.im/softkomik'],
        ['the first host', { backBS3: true, storageInter2: true }, 'https://psy1.komik.im'],
        ['the first host', {}, 'https://psy1.komik.im'],
    ])(
        'should take the images of the encrypted data of the chapter, on %s for the flags %j',
        async (_, flags, host) => {
            site(async () =>
                page(await encrypted({ data: { data: { _id: 'x', ...flags } }, imgList: IMAGES })),
            );
            const pages = await new Softkomik()._getPages(chapter);
            expect(pages.map(payloadOf)).toEqual([
                { image: 'new-filee/lookism/chapter-638/softkomik-0.webp', host },
                { image: 'new-filee/lookism/chapter-638/softkomik-1.webp', host },
            ]);
            expect(requests[0].url).toBe(
                'https://softkomik.app/lookism-bahasa-indonesia/chapter/638',
            );
        },
    );

    it('should say that a chapter without images may need an account of the website', async () => {
        site(async () => page(await encrypted({ data: { data: { _id: 'x' } }, imgList: [] })));
        await expect(new Softkomik()._getPages(chapter)).rejects.toThrow(
            'The chapter "Chapter 638" of Softkomik has no pages, or only shows them to an account of the website.',
        );
    });

    const IMAGE = 'new-filee/lookism/chapter-638/softkomik-0.webp';

    it('should ask the host of the chapter with the website as referrer and the id of the reader', async () => {
        site((url) => image(url.href));
        const data = await new Softkomik()._handleConnectorURI({
            image: IMAGE,
            host: 'https://image.komik.im/softkomik',
        });
        expect(data.mimeType).toBe('image/webp');
        expect(requests).toHaveLength(1);
        expect(requests[0].url).toBe(`https://image.komik.im/softkomik/${IMAGE}?id=T4Kmwztku`);
        expect(requests[0].headers.get('x-referer')).toBe('https://softkomik.app/');
    });

    it.each([
        [
            'refuses it with a status',
            () => image('https://psy1.komik.im/x', 403, 'application/xml'),
        ],
        [
            'gives the image of refusal',
            () => image('https://softkomik.app/baca-image.jpeg?id=T4Kmwztku', 200, 'image/jpeg'),
        ],
        ['cannot be reached', () => Promise.reject(new TypeError('Failed to fetch'))],
    ])('should ask the other host when the first one %s', async (_, refusal) => {
        site((url) => (url.host === 'psy1.komik.im' ? refusal() : image(url.href)));
        const data = await new Softkomik()._handleConnectorURI({
            image: IMAGE,
            host: 'https://psy1.komik.im',
        });
        expect(data.mimeType).toBe('image/webp');
        expect(requests.map((request) => new URL(request.url).host)).toEqual([
            'psy1.komik.im',
            'image.komik.im',
        ]);
    });

    it('should say that the hosts refused the page when both give the image of refusal', async () => {
        site(() => image('https://softkomik.app/baca-image.jpeg?id=T4Kmwztku', 200, 'image/jpeg'));
        await expect(
            new Softkomik()._handleConnectorURI({ image: IMAGE, host: 'https://psy1.komik.im' }),
        ).rejects.toThrow(
            'The image hosts of Softkomik refused the page (they gave /baca-image.jpeg)',
        );
    });
});

describe('the helpers of Softkomik', () => {
    it.each([
        ['001', '1'],
        ['638', '638'],
        ['012.5', '12.5'],
        ['1.2.3', '1.2.3'],
        ['extra', 'extra'],
    ])('should name the chapter %s as %s', (text, expected) => {
        expect(chapterNumberOf(text)).toBe(expected);
    });

    it('should refuse a page without data of Next.js', () => {
        expect(() => nextDataOf('<html></html>')).toThrow('The page holds no data of Next.js!');
    });

    it('should be at softkomik.app, a setting that the user can change, and send the new address as referrer', () => {
        const connector = new Softkomik();
        expect(connector.url).toBe('https://softkomik.app');
        connector.url = 'https://v2.softkomik.online/';
        expect(connector.url).toBe('https://v2.softkomik.online');
        expect(Engine.Settings.save).toHaveBeenCalled();
        connector._applyURL();
        expect(connector.requestOptions.headers.get('x-referer')).toBe(
            'https://v2.softkomik.online/',
        );
        expect(connector.canHandleURI(new URL('https://softkomik.example/x'))).toBe(false);
    });
});

// @vitest-environment happy-dom
// ManhwaIndo (its pages and the chapters in their script), KomikNesia (an API whose answers are AES encrypted with a key
// of their time) and DoujinDesu (an API whose answers are XORed with a key of the hour), as the extensions of Keiyoushi
// read them. The encryptions are made here with node:crypto, after the code of Keiyoushi, so the connectors are checked
// against an independent implementation. The shapes are the ones that the websites had on 2026-12-12.

const crypto = require('node:crypto');

let ManhwaIndo = null;
let chapterConfigOf = null;
let KomikNesia = null;
let decryptKomikNesia = null;
let DoujinDesu = null;
let keyOfHour = null;
let decryptDoujinDesu = null;
let EventListeners = null;

beforeAll(async () => {
    ({ default: ManhwaIndo, chapterConfigOf } = await import('../mjs/connectors/ManhwaIndo.mjs'));
    ({ default: KomikNesia, decryptAnswer: decryptKomikNesia } =
        await import('../mjs/connectors/KomikNesia.mjs'));
    ({
        default: DoujinDesu,
        keyOfHour,
        decryptAnswer: decryptDoujinDesu,
    } = await import('../mjs/connectors/DoujinDesu.mjs'));
    EventListeners = (await import('../mjs/engine/Enums.mjs')).default.EventListener;
});

let requests = null;

beforeEach(() => {
    globalThis.Engine = {
        Settings: { save: vi.fn(), addEventListener: vi.fn() },
        Storage: { sanatizePath: (path) => path },
    };
    vi.stubGlobal('EventListener', EventListeners);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete globalThis.Engine;
});

// the website: `answer(url, request)` gives a Response, an object (JSON) or a page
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

describe('ManhwaIndo', () => {
    const card = (slug, title) =>
        `<li class="bm-card-wrap"><a class="bm-card series" href="https://www.manhwaindo.my/series/${slug}/"><span class="bm-cover"><img src="http://imgx-id.gmbr.pro/${slug}.jpg"></span><span class="bm-card__title">${title}</span></a></li>`;

    it('should read every page of the series, all at once after the first names the last', async () => {
        site((url) => {
            const page = Number((url.pathname.match(/\/page\/(\d+)\//) || [0, 1])[1]);
            return `<ul>${card(`s-${page}`, `Series ${page}`)}</ul>
                <nav class="bm-pager"><a href="https://www.manhwaindo.my/series/page/2/?sort=title">2</a><a href="https://www.manhwaindo.my/series/page/3/?sort=title">3</a><a class="next" href="#">›</a></nav>`;
        });
        const mangas = await new ManhwaIndo()._getMangas();
        expect(mangas).toEqual(
            [1, 2, 3].map((page) => ({ id: `/series/s-${page}/`, title: `Series ${page}` })),
        );
        expect(requests.map((request) => request.url).sort()).toEqual([
            'https://www.manhwaindo.my/series/?sort=title',
            'https://www.manhwaindo.my/series/page/2/?sort=title',
            'https://www.manhwaindo.my/series/page/3/?sort=title',
        ]);
    });

    const script = (chapters, total) =>
        `<script>window.agcChapterListConfig = { seriesId: 41459, total: ${total} };
         var agcInitialChapters = ${JSON.stringify(chapters)};</script>`;
    const chapter = (number) => ({
        id: 467000 + number,
        url: `https://www.manhwaindo.my/50kg-cinderella-chapter-${number}/`,
        chapter: String(number),
        time: '2 months lalu',
        date: 1791922560,
    });

    it('should take the chapters of the script of the page, all of them when it holds all', async () => {
        site(() => script([chapter(2), chapter(1)], 2));
        const chapters = await new ManhwaIndo()._getChapters({ id: '/series/50kg-cinderella/' });
        expect(chapters).toEqual([
            { id: '/50kg-cinderella-chapter-2/', title: 'Chapter 2' },
            { id: '/50kg-cinderella-chapter-1/', title: 'Chapter 1' },
        ]);
        expect(requests).toHaveLength(1);
    });

    it('should ask the API for the chapters when the page holds only the first of them', async () => {
        site((url) =>
            url.pathname === '/wp-json/agc/v1/chapters'
                ? [chapter(3), chapter(2), chapter(1)]
                : script([chapter(3)], 3),
        );
        const chapters = await new ManhwaIndo()._getChapters({ id: '/series/50kg-cinderella/' });
        expect(chapters.map((entry) => entry.title)).toEqual([
            'Chapter 3',
            'Chapter 2',
            'Chapter 1',
        ]);
        expect(requests[1].url).toBe(
            'https://www.manhwaindo.my/wp-json/agc/v1/chapters?series=41459',
        );
        expect(requests[1].headers.get('x-referer')).toBe(
            'https://www.manhwaindo.my/series/50kg-cinderella/',
        );
    });

    it('should take the images of the reader once each, over https', async () => {
        site(
            () =>
                `<div class="reader-area"><img src="http://imgx-id.gmbr.pro/a/1.webp"><img src="http://imgx-id.gmbr.pro/a/1.webp"><img src="https://imgx-id.gmbr.pro/a/2.webp"></div><img src="https://www.manhwaindo.my/logo.png">`,
        );
        expect(await new ManhwaIndo()._getPages({ id: '/50kg-cinderella-chapter-1/' })).toEqual([
            'https://imgx-id.gmbr.pro/a/1.webp',
            'https://imgx-id.gmbr.pro/a/2.webp',
        ]);
    });

    it('should say when the page of a series holds no chapters', () => {
        expect(() => chapterConfigOf('<html></html>')).toThrow(
            'The page of the series holds no chapters!',
        );
    });
});

// an answer of KomikNesia as its API encrypts it (KomikNesia.kt: the key is the text of time / 32, padded to 32)
function encryptKomikNesia(value, time) {
    const key = (time / 32).toFixed(8).padEnd(32, '0').slice(0, 32);
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(key), iv);
    const body = Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final()]);
    return { encrypted: true, data: body.toString('base64'), time };
}

describe('KomikNesia', () => {
    it.each([1797021001.123, 1700000000, 0.5])(
        'should decrypt an answer of the time %s',
        async (time) => {
            const value = { data: [{ title: 'Ünïcode ✓', slug: 'x' }] };
            const { data } = encryptKomikNesia(value, time);
            expect(JSON.parse(await decryptKomikNesia(data, time))).toEqual(value);
        },
    );

    it('should read the list from the API, page by page, whether an answer is encrypted or not', async () => {
        site((url) => {
            const page = Number(url.searchParams.get('page'));
            const value = {
                data: [{ title: ` Komik ${page} `, slug: `komik-${page}` }],
                meta: { page, total_pages: 2 },
            };
            return page === 1 ? encryptKomikNesia(value, 1797021001.5) : value;
        });
        expect(await new KomikNesia()._getMangas()).toEqual([
            { id: '/komik/komik-1', title: 'Komik 1' },
            { id: '/komik/komik-2', title: 'Komik 2' },
        ]);
        const first = new URL(requests[0].url);
        expect(first.origin + first.pathname).toBe('https://api-be.komiknesia.my.id/api/contents');
        expect(first.searchParams.get('orderBy')).toBe('Az');
    });

    it('should take the chapters of a comic and the images of a chapter', async () => {
        site((url) =>
            url.pathname.startsWith('/api/comic/')
                ? encryptKomikNesia(
                      {
                          data: {
                              title: 'X',
                              slug: 'x',
                              chapters: [{ title: 'Chapter 2 ', slug: 'x-chapter-2', number: '2' }],
                          },
                      },
                      99,
                  )
                : { data: { images: ['https://cdn.example/1.jpg', 'https://cdn.example/2.jpg'] } },
        );
        const connector = new KomikNesia();
        expect(await connector._getChapters({ id: '/komik/x' })).toEqual([
            { id: '/view/x-chapter-2', title: 'Chapter 2' },
        ]);
        expect(await connector._getPages({ id: '/view/x-chapter-2' })).toEqual([
            'https://cdn.example/1.jpg',
            'https://cdn.example/2.jpg',
        ]);
        expect(new URL(requests[1].url).pathname).toBe('/api/chapters/slug/x-chapter-2');
    });
});

// the key of an hour and the XOR of DoujinDesu, written after Decryptor.kt of Keiyoushi (with BigInt, as Kotlin's Long)
const SALT = 'doujindesu-scrapers-cannot-read-this-super-secret-salt-2026-v2';
function referenceKey(hour) {
    let a = 0;
    for (const ch of `${SALT}_${hour}`) {
        a = Number(BigInt.asIntN(32, BigInt(a) * 32n - BigInt(a) + BigInt(ch.charCodeAt(0))));
    }
    let l = a !== 0 ? BigInt(Math.abs(a)) : 123456789n;
    let key = '';
    for (let i = 0; i < 32; i++) {
        l = (l * 1664525n + 1013904223n) % 4294967296n;
        key += String.fromCharCode(33 + Number(l % 93n));
    }
    return key;
}

function encryptDoujinDesu(value, key) {
    const text = encodeURIComponent(JSON.stringify(value));
    let carry = 42;
    let hex = '';
    for (let i = 0; i < text.length; i++) {
        const byte =
            (text.charCodeAt(i) ^ key.charCodeAt(i % key.length) ^ (i * 13) ^ carry) & 0xff;
        hex += byte.toString(16).padStart(2, '0');
        carry = (carry + byte) % 256;
    }
    return hex;
}

describe('DoujinDesu', () => {
    const NOW = Date.UTC(2026, 11, 12, 10, 30);
    const HOUR = Math.floor(NOW / 3600000);

    it.each([0, 1, 499000, HOUR])(
        'should make the key of the hour %s as Keiyoushi does',
        (hour) => {
            expect(keyOfHour(hour)).toBe(referenceKey(hour));
        },
    );

    it.each([
        ['this hour', 0],
        ['the hour before', -1],
        ['the hour after', 1],
    ])('should decrypt an answer made with the key of %s', (_, offset) => {
        const value = [{ title: 'Tom & Jerry ✓ 100%', slug: 'tom+jerry' }];
        expect(
            decryptDoujinDesu(encryptDoujinDesu(value, referenceKey(HOUR + offset)), NOW),
        ).toEqual(value);
    });

    it('should say so when no key of the three hours fits', () => {
        const hex = encryptDoujinDesu({ a: 1 }, referenceKey(HOUR + 5));
        expect(() => decryptDoujinDesu(hex, NOW)).toThrow('the website changed its key');
    });

    it('should send the secret to the API only, read the list by its total, and take the signed pages', async () => {
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
        const key = referenceKey(HOUR);
        site((url) => {
            if (url.pathname === '/api/manga') {
                const offset = Number(url.searchParams.get('offset'));
                return new Response(
                    JSON.stringify({
                        _enc_resp_: encryptDoujinDesu(
                            [{ title: `M ${offset}`, slug: `m-${offset}` }],
                            key,
                        ),
                    }),
                    { headers: { 'content-type': 'application/json', 'x-total-count': '30' } },
                );
            }
            if (url.pathname === '/api/manga/m-0') {
                return {
                    _enc_resp_: encryptDoujinDesu(
                        { slug: 'm-0', title: 'M', chapters: [{ id: 'c-1', chapter_number: 1.5 }] },
                        key,
                    ),
                };
            }
            return {
                _enc_resp_: encryptDoujinDesu(
                    {
                        content_urls: ['https://amz-ch.desu.pics/1.webp?a=1&amp;b=2'],
                        manga_slug: 'm-0',
                    },
                    key,
                ),
            };
        });
        const connector = new DoujinDesu();
        expect(await connector._getMangas()).toEqual([
            { id: '/manga/m-0/', title: 'M 0' },
            { id: '/manga/m-24/', title: 'M 24' },
        ]);
        expect(
            requests.every(
                (request) =>
                    request.headers.get('x-app-secret') === 'dfdf72051dbfdc7d76889ebd31324e74',
            ),
        ).toBe(true);
        expect(await connector._getChapters({ id: '/manga/m-0/' })).toEqual([
            { id: 'c-1', title: 'Chapter 1.5' },
        ]);
        expect(await connector._getPages({ id: 'c-1' })).toEqual([
            'https://amz-ch.desu.pics/1.webp?a=1&b=2',
        ]);
        expect(new URL(requests.at(-1).url).pathname).toBe('/api/chapters/c-1');
        expect(connector.requestOptions.headers.get('x-app-secret')).toBeNull();
        expect(connector.requestOptions.headers.get('x-referer')).toBe('https://doujin.desu.xxx/');
        vi.useRealTimers();
    });
});

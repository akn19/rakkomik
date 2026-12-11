// Comix (comix.li, formerly comix.to): the signature of the requests and the encryption of the answers of the API, as the
// Comix extension of Keiyoushi does them, checked here against node:crypto (HMAC-SHA-256) and zlib (raw deflate); and the
// image protection: XOR encryption of the first bytes and tile scrambling.
const crypto = require('node:crypto');
const zlib = require('node:zlib');
// The reference generators below follow HaruNeko's Comix.ts independently of the connector code.
let Comix = null;

beforeAll(async () => {
    Comix = await import('../mjs/connectors/ComixTo.mjs');
    MATERIAL = materialOf(HMAC_KEY, MASK);
});

// the initial state of SHA-256
const IV = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
].map((word) => word | 0);

const HMAC_KEY = Buffer.from('the secret of the website, below 64 bytes');
const MASK = Uint8Array.from({ length: 1024 }, (_, index) => (index * 31 + 7) & 0xff);
let MATERIAL = null;

// the material that the website hands out: the inner and outer states of an HMAC-SHA-256 with the key, then the mask
function materialOf(key, mask) {
    const state = (pad) => {
        const block = new Uint8Array(64).fill(pad);
        key.forEach((byte, index) => (block[index] ^= byte));
        return Comix.compressBlock(Int32Array.from(IV), block);
    };
    const material = new Uint8Array(1088);
    [...state(0x36), ...state(0x5c)].forEach((word, index) => {
        material.set(
            [word >>> 24, (word >>> 16) & 0xff, (word >>> 8) & 0xff, word & 0xff],
            index * 4,
        );
    });
    material.set(mask, 64);
    return material;
}

// an answer of the API as the website encrypts it: raw deflate, masked from a rotation that the first two bytes name
function encryptAnswer(text, start = 1500) {
    const deflated = zlib.deflateRawSync(Buffer.from(text));
    const rotation = start % 1024;
    const bytes = new Uint8Array(deflated.length + 2);
    bytes[0] = start >> 8;
    bytes[1] = start & 0xff;
    deflated.forEach((byte, index) => (bytes[index + 2] = byte ^ MASK[(rotation + index) % 1024]));
    return bytes;
}

function webp(size) {
    const bytes = new Uint8Array(size);
    bytes.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    for (let index = 12; index < size; index++) {
        bytes[index] = (index * 7) & 0xff;
    }
    return bytes;
}

function xorShiftKeystream(key, count, highByte) {
    let state = key | 0;
    return Array.from({ length: count }, () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return highByte ? state >>> 24 : state & 0xff;
    });
}

function lcgKeystream(key, count) {
    return Array.from({ length: count }, () => {
        key = (key * 1000005 + 1234567891) >> 0;
        return key >>> 24;
    });
}

function encrypt(plain, keystream, limit) {
    const bytes = plain.slice();
    for (let index = 0; index < Math.min(limit, bytes.length); index++) {
        bytes[index] ^= keystream[index];
    }
    return bytes;
}

// Seeded Fisher-Yates, returned inversed (HaruNeko Comix.ts / Keiyoushi Descrambler.kt).
// The LCG uses exact unsigned 32-bit arithmetic (BigInt), as the Kotlin extension does; HaruNeko
// keeps the LCG state as an untruncated double, which only matches for the first step.
function referenceSequence(init, salt, algorithm, count) {
    const inits = { '03632': 58414, '02900': 117532 };
    let seed = (inits[init] ?? 0) ^ salt;
    if (algorithm === '3') {
        seed |= 1;
    }
    let state = seed;
    let big = BigInt(seed >>> 0);
    const next =
        algorithm === '3'
            ? () => {
                  state ^= state << 13;
                  state ^= state >>> 17;
                  state ^= state << 5;
                  return state >>> 0;
              }
            : () => {
                  big = (big * 1664525n + 1013904223n) & 0xffffffffn;
                  return Number(big);
              };
    const indices = [...new Array(Math.max(1, count)).keys()];
    for (let current = indices.length - 1; current > 0; current--) {
        const random = next() % (current + 1);
        [indices[current], indices[random]] = [indices[random], indices[current]];
    }
    const inverse = new Array(count);
    for (let index = 0; index < indices.length; index++) {
        inverse[indices[index]] = index;
    }
    return inverse;
}

describe('comix.to image decryption', () => {
    const plain = webp(256);

    it('should decrypt XorShift32 (high byte) with the odd seed', () => {
        const key = 123456790;
        const encrypted = encrypt(plain, xorShiftKeystream(key | 1, 256, true), 100);
        expect(Array.from(Comix.decryptImage(encrypted, key, 100))).toEqual(Array.from(plain));
    });

    it('should decrypt XorShift32 (low byte)', () => {
        const key = 987654321;
        const encrypted = encrypt(plain, xorShiftKeystream(key, 256, false), 64);
        expect(Array.from(Comix.decryptImage(encrypted, key, 64))).toEqual(Array.from(plain));
    });

    it('should decrypt the LCG variant', () => {
        const key = 424242;
        const encrypted = encrypt(plain, lcgKeystream(key, 256), 128);
        expect(Array.from(Comix.decryptImage(encrypted, key, 128))).toEqual(Array.from(plain));
    });

    it('should only touch the announced number of bytes', () => {
        const key = 31337;
        const encrypted = encrypt(plain, xorShiftKeystream(key | 1, 256, true), 32);
        const decrypted = Comix.decryptImage(encrypted, key, 32);
        expect(Array.from(decrypted.slice(32))).toEqual(Array.from(plain.slice(32)));
    });

    it('should refuse data that does not decrypt to an image', () => {
        expect(Comix.decryptImage(new Uint8Array(64).fill(7), 1234, 64)).toBeUndefined();
    });
});

describe('comix.to tile scrambling', () => {
    it.each([
        ['03632', 1234, '3'],
        ['02900', 99, '3'],
        ['', 777, '3'],
        ['03632', 1234, '1'],
        ['02900', 5, '2'],
        ['unknown', 424242, ''],
    ])(
        'should match the reference order for hash "%s", seed %i, algorithm "%s"',
        (hash, seed, algorithm) => {
            expect(Comix.scrambleOrder(25, hash, seed, algorithm)).toEqual(
                referenceSequence(hash, seed, algorithm, 25),
            );
        },
    );

    it('should return a permutation for any grid size', () => {
        for (const count of [1, 4, 9, 25, 36]) {
            const order = Comix.scrambleOrder(count, '03632', 4711, '3');
            expect([...order].sort((a, b) => a - b)).toEqual([...new Array(count).keys()]);
        }
    });
});

describe('the domain of Comix', () => {
    beforeEach(() => {
        globalThis.Engine = { Settings: { save: vi.fn() } };
    });

    afterEach(() => {
        delete globalThis.Engine;
    });

    it('should be comix.li, which comix.to moved to, and a setting that the user can change', () => {
        const connector = new Comix.default();
        expect(connector.id).toBe('comixto');
        expect(connector.label).toBe('Comix');
        expect(connector.url).toBe('https://comix.li');
        connector.config.url.value = ' https://comix.example/ ';
        expect(connector.url).toBe('https://comix.example');
    });

    it('should save the setting when the address is set', () => {
        const connector = new Comix.default();
        connector.url = 'https://comix.example';
        expect(connector.config.url.value).toBe('https://comix.example');
        expect(Engine.Settings.save).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['https://comix.li/title/abc12-one-piece', true],
        ['https://comix.to/title/abc12-one-piece', true],
        ['http://comix.li/title/abc12-one-piece', true],
        ['https://comix.example/title/abc12-one-piece', false],
        ['https://notcomix.li/title/abc12-one-piece', false],
        ['https://comix.li.example.com/title/abc12-one-piece', false],
    ])('should know whether it handles %s', (link, handled) => {
        expect(new Comix.default().canHandleURI(new URL(link))).toBe(handled);
    });

    it('should handle the links of a domain that the user set', () => {
        const connector = new Comix.default();
        connector.config.url.value = 'https://comix.example';
        expect(connector.canHandleURI(new URL('https://comix.example/title/abc12-x'))).toBe(true);
    });

    it('should read the key of the website from a hidden window of its start page, on the domain of the setting', async () => {
        const fetchUI = vi.fn(async () => ({ kid: 'ctp', material: Array.from(MATERIAL) }));
        globalThis.Engine.Request = { fetchUI };
        const connector = new Comix.default();
        const key = await connector._siteKey();
        expect(key.id).toBe('ctp');
        expect(fetchUI.mock.calls[0][0].url).toBe('https://comix.li/');
        // once: the key is kept
        await connector._siteKey();
        expect(fetchUI).toHaveBeenCalledTimes(1);
    });
});

describe('the key of Comix', () => {
    it.each([
        ['/api/v1/manga/k7yg7/chapters?page=1&limit=100&order[number]=desc&v=0&w=0'],
        ['/api/v1/chapters/2536461?v=0&w=0'],
        ['/api/v1/manga?page=2&limit=100'],
    ])('should sign %s as an HMAC-SHA-256 of the canonical address, cut to 12 bytes', (address) => {
        const key = new Comix.SiteKey('ctp', MATERIAL);
        const url = new URL('https://comix.li' + address);
        const expected = crypto
            .createHmac('sha256', HMAC_KEY)
            .update('z|' + Comix.canonical(url))
            .digest()
            .subarray(0, 12)
            .toString('base64url');
        expect(key.sign(url)).toBe('ctp~' + expected);
    });

    it('should sign messages of every length the same way node:crypto does', () => {
        const key = new Comix.SiteKey('k', MATERIAL);
        for (const length of [0, 1, 53, 54, 55, 56, 63, 64, 119, 120, 200]) {
            const url = new URL('https://comix.li/api/v1/' + 'x'.repeat(length));
            const expected = crypto
                .createHmac('sha256', HMAC_KEY)
                .update('z|' + Comix.canonical(url))
                .digest()
                .subarray(0, 12)
                .toString('base64url');
            expect(key.sign(url)).toBe('k~' + expected);
        }
    });

    it.each([
        [
            '/api/v1/manga/k7yg7/chapters?page=1&limit=100&order[number]=desc&v=0&w=0',
            '/manga/k7yg7/chapters?limit=100&order[number]=desc&page=1&v=0&w=0',
        ],
        ['/api/v1/manga', '/manga'],
        [
            '/api/v1/manga?genres_in[]=4&genres_in[]=2&page=1',
            '/manga?genres_in[0]=4&genres_in[1]=2&page=1',
        ],
        ['/api/v1/manga?order[score]=desc&order[a]=asc', '/manga?order[a]=asc&order[score]=desc'],
        ['/api/v1/chapters/1?v=0&_=ctp~signature', '/chapters/1?v=0'],
        ['/api/v1/manga?keyword=one%20piece', '/manga?keyword=one piece'],
    ])('should make %s canonical as %s', (address, expected) => {
        expect(Comix.canonical(new URL('https://comix.li' + address))).toBe(expected);
    });

    it('should decrypt an answer of the API, whatever rotation it starts from', () => {
        const key = new Comix.SiteKey('ctp', MATERIAL);
        const text = JSON.stringify({ result: { items: [{ id: 1, name: 'Ünïcode ✓' }] } });
        for (const start of [0, 1, 1023, 1024, 40000, 65535]) {
            expect(key.decrypt(encryptAnswer(text, start))).toBe(text);
        }
    });

    it('should refuse an answer that is too short, and material of another size', () => {
        expect(() => new Comix.SiteKey('ctp', MATERIAL).decrypt(new Uint8Array(1))).toThrow(
            'The encrypted answer is too short!',
        );
        expect(() => new Comix.SiteKey('ctp', new Uint8Array(1000))).toThrow(
            'The key of the website has an unknown size!',
        );
    });
});

describe('the API of Comix', () => {
    const payloadOf = (uri) =>
        JSON.parse(Buffer.from(new URL(uri).searchParams.get('payload'), 'base64').toString());

    const json = (value, status = 200, headers = {}) =>
        new Response(JSON.stringify(value), {
            status,
            headers: { 'content-type': 'application/json', ...headers },
        });

    const encrypted = (value) =>
        new Response(encryptAnswer(JSON.stringify(value)), {
            status: 200,
            headers: { 'content-type': 'application/octet-stream', 'x-enc': '3' },
        });

    let fetchUI = null;
    let requests = null;

    // the website: `answer(url)` gives the answer of a request; the key comes from the hidden window
    function createConnector(answer) {
        requests = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (request) => {
                requests.push(request);
                return answer(new URL(request.url));
            }),
        );
        fetchUI = vi.fn(async (request) =>
            request.url.includes('/@waf/') ? true : { kid: 'ctp', material: Array.from(MATERIAL) },
        );
        globalThis.Engine = { Settings: { save: vi.fn() }, Request: { fetchUI } };
        const connector = new Comix.default();
        connector.wait = vi.fn(async () => undefined);
        return connector;
    }

    afterEach(() => {
        vi.unstubAllGlobals();
        delete globalThis.Engine;
    });

    const chapter = (id, number, extra = {}) => ({
        id,
        number,
        name: null,
        url: `/title/k7yg7-the-spark-in-your-eyes/${id}-chapter-${number}`,
        group: null,
        ...extra,
    });

    it('should sign every request, ask as the page of the website would, and decrypt the answer', async () => {
        const connector = createConnector((url) =>
            encrypted({
                result: {
                    items: [chapter(2536461, 66, { name: 'The Period', group: { name: 'UToon' } })],
                    meta: { page: 1, lastPage: 1 },
                },
            }),
        );
        const chapters = await connector._getChapters({
            id: '/title/k7yg7-the-spark-in-your-eyes',
        });
        expect(chapters).toEqual([
            {
                id: '/title/k7yg7-the-spark-in-your-eyes/2536461-chapter-66',
                title: '66 - The Period [UToon]',
            },
        ]);
        const [request] = requests;
        const url = new URL(request.url);
        expect(url.origin + url.pathname).toBe('https://comix.li/api/v1/manga/k7yg7/chapters');
        expect(Object.fromEntries(url.searchParams)).toMatchObject({
            page: '1',
            limit: '100',
            'order[number]': 'desc',
            v: '0',
            w: '0',
        });
        const unsigned = new URL(url);
        unsigned.searchParams.delete('_');
        expect(url.searchParams.get('_')).toBe(new Comix.SiteKey('ctp', MATERIAL).sign(unsigned));
        expect(request.headers.get('x-requested-with')).toBe('XMLHttpRequest');
        expect(request.headers.get('x-rt')).toBe('0');
        expect(request.headers.get('accept')).toBe('application/json');
        expect(request.headers.get('x-referer')).toBe(
            'https://comix.li/title/k7yg7-the-spark-in-your-eyes',
        );
        expect(request.credentials).toBe('include');
    });

    it('should take an answer that is not encrypted as it is', async () => {
        const connector = createConnector(() =>
            json({ result: { items: [chapter(1, 1)], meta: { page: 1, lastPage: 1 } } }),
        );
        const chapters = await connector._getChapters({ id: '/title/abc12-x' });
        expect(chapters.map((entry) => entry.title)).toEqual(['1']);
    });

    it('should read every page of the chapters, and of the list of the mangas', async () => {
        const connector = createConnector((url) => {
            const page = Number(url.searchParams.get('page'));
            if (url.pathname === '/api/v1/manga') {
                return encrypted({
                    result: {
                        items: [{ title: `Manga ${page}`, url: `/title/m${page}-manga-${page}` }],
                        meta: { page, lastPage: 3 },
                    },
                });
            }
            return encrypted({
                result: { items: [chapter(page, 10 - page)], meta: { page, lastPage: 2 } },
            });
        });
        expect(await connector._getMangas()).toEqual([
            { id: '/title/m1-manga-1', title: 'Manga 1' },
            { id: '/title/m2-manga-2', title: 'Manga 2' },
            { id: '/title/m3-manga-3', title: 'Manga 3' },
        ]);
        const chapters = await connector._getChapters({
            id: '/title/k7yg7-the-spark-in-your-eyes',
        });
        expect(chapters.map((entry) => entry.title)).toEqual(['9', '8']);
        // the key was read once
        expect(fetchUI).toHaveBeenCalledTimes(1);
    });

    it('should read the key again when the website retired it, and ask once more', async () => {
        let refused = false;
        const connector = createConnector(() => {
            if (!refused) {
                refused = true;
                return json({ code: 'key_retired' }, 403);
            }
            return encrypted({ result: { items: [], meta: { page: 1, lastPage: 1 } } });
        });
        expect(await connector._getChapters({ id: '/title/abc12-x' })).toEqual([]);
        expect(fetchUI).toHaveBeenCalledTimes(2);
        expect(requests).toHaveLength(2);
    });

    it('should let the website check the visitor in a window that is shown, and ask again after it', async () => {
        let checked = false;
        const connector = createConnector(() =>
            checked
                ? encrypted({ result: { items: [chapter(1, 1)], meta: { page: 1, lastPage: 1 } } })
                : json({ error: 'captcha_required', challenge: '/@waf/challenge' }, 403),
        );
        fetchUI.mockImplementation(async (request, script, timeout, images, preferences) => {
            if (request.url.includes('/@waf/')) {
                checked = true;
                return true;
            }
            return { kid: 'ctp', material: Array.from(MATERIAL) };
        });
        const chapters = await connector._getChapters({ id: '/title/abc12-x' });
        expect(chapters).toHaveLength(1);
        const check = fetchUI.mock.calls.find(([request]) => request.url.includes('/@waf/'));
        expect(check[0].url).toBe('https://comix.li/@waf/challenge?return=%2F');
        expect(check[4]).toEqual({ show: true });
        expect(check[1]).toContain('/@waf');
    });

    it('should say so when the check of the website was not passed', async () => {
        const connector = createConnector(() =>
            json({ error: 'captcha_required', challenge: '/@waf/challenge' }, 403),
        );
        await expect(connector._getChapters({ id: '/title/abc12-x' })).rejects.toThrow(
            'The check of the website Comix was not passed, try again.',
        );
        expect(requests).toHaveLength(2);
    });

    it('should ask once more after a bad gateway, and then give up with the status', async () => {
        const connector = createConnector(
            () => new Response('', { status: 502, statusText: 'Bad Gateway' }),
        );
        await expect(connector._getChapters({ id: '/title/abc12-x' })).rejects.toThrow(
            'Failed to receive content from "https://comix.li/api/v1/manga/abc12/chapters" (status: 502) - Bad Gateway',
        );
        expect(connector.wait).toHaveBeenCalledWith(5000);
        expect(requests).toHaveLength(2);
    });

    it('should hand out the pages with the other hosts of the same image', async () => {
        const connector = createConnector(() =>
            encrypted({
                result: {
                    pages: {
                        items: [
                            { url: 'https://n1.img-a.net/i/1.webp' },
                            { url: 'https://n1.img-a.net/i/2.webp' },
                        ],
                        alt: ['img-b.net', 'img-c.net'],
                        alt2: 'img-d.net',
                        alt_node: 'n2',
                    },
                },
            }),
        );
        const pages = await connector._getPages({
            id: '/title/k7yg7-the-spark-in-your-eyes/2536461-chapter-66',
        });
        expect(new URL(requests[0].url).pathname).toBe('/api/v1/chapters/2536461');
        expect(payloadOf(pages[0])).toEqual({
            url: 'https://n1.img-a.net/i/1.webp',
            alternatives: [
                'https://n1.img-b.net/i/1.webp?r=1',
                'https://n1.img-d.net/i/1.webp?r=2',
                'https://n2.img-a.net/i/1.webp?r=3',
                'https://n2.img-b.net/i/1.webp?r=4',
                'https://n2.img-d.net/i/1.webp?r=5',
            ],
        });
        expect(payloadOf(pages[1]).alternatives[0]).toBe('https://n1.img-c.net/i/2.webp?r=1');
    });

    it('should take an image from the next host when one fails, and say why when none has it', async () => {
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
        const connector = createConnector((url) => {
            if (url.hostname === 'n1.img-a.net') {
                return Promise.reject(new TypeError('Failed to fetch'));
            }
            if (url.hostname === 'n1.img-b.net') {
                return new Response('', { status: 503, statusText: 'Service Unavailable' });
            }
            return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
        });
        const payload = {
            url: 'https://n1.img-a.net/i/1.png',
            alternatives: ['https://n1.img-b.net/i/1.png?r=1', 'https://n2.img-a.net/i/1.png?r=2'],
        };
        const image = await connector._handleConnectorURI(payload);
        expect([...image.data]).toEqual([...png]);
        expect(requests.map((request) => request.url)).toEqual([
            payload.url,
            ...payload.alternatives,
        ]);
        // no Referer for the image hosts
        expect(requests[0].headers.get('x-referer')).toBeNull();

        await expect(
            connector._handleConnectorURI({
                url: payload.url,
                alternatives: [payload.alternatives[0]],
            }),
        ).rejects.toThrow(
            'Failed to receive content from "https://n1.img-b.net/i/1.png?r=1" (status: 503)',
        );
    });
});

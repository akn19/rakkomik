// MangaDex: since December 2026 the API and uploads.mangadex.org send a request that says it is a browser to a bot
// challenge ("if this isn't a browser, don't send a browser UA"), so the connector names the application instead, as the
// extension of Keiyoushi does. The images come from the node of MangaDex@Home that the API names for the chapter, and
// from uploads.mangadex.org when that node does not answer; a node that fails is passed over.

let MangaDex = null;

beforeAll(async () => {
    MangaDex = (await import('../mjs/connectors/MangaDex.mjs')).default;
});

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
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

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const image = () =>
    new Response(new Blob([PNG], { type: 'image/png' }), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) },
    });

// what the API and uploads.mangadex.org answer a browser with, after the redirect
const challenge = () =>
    new Response('<html>bot challenge</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
    });

const PAYLOAD = {
    networkNode: 'https://node.mangadex.network/token/data/',
    hash: '1c41e55e32b21321ff11907469e5c323',
    file: 'x1-216a1435.png',
};

function createConnector(answer) {
    const requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            requests.push(request);
            return answer(request.url);
        }),
    );
    const connector = new MangaDex();
    connector.wait = vi.fn(async () => undefined);
    return { connector, requests };
}

describe('MangaDex', () => {
    it('should name the application to the API instead of saying it is a browser', async () => {
        const { connector, requests } = createConnector(() => json({ data: [] }));
        await connector._getChaptersFromPage({ id: 'manga-1' }, 0);
        const [request] = requests;
        expect(request.headers.get('x-user-agent')).toBe('RakKomik (MangaDex connector)');
        expect(request.headers.get('x-user-agent')).not.toMatch(/Mozilla|Chrome|Safari/);
        expect(request.headers.get('x-sec-ch-ua')).toBeNull();
    });

    it('should leave out the chapters that are only links to another website', async () => {
        const { connector, requests } = createConnector(() => json({ data: [] }));
        await connector._getChaptersFromPage({ id: 'manga-1' }, 2);
        const uri = new URL(requests[0].url);
        expect(uri.origin + uri.pathname).toBe('https://api.mangadex.org/chapter');
        expect(uri.searchParams.get('includeExternalUrl')).toBe('0');
        expect(uri.searchParams.get('manga')).toBe('manga-1');
        expect(uri.searchParams.get('offset')).toBe('200');
    });

    it('should open no window of the website to prepare, which would only show the bot challenge', async () => {
        globalThis.Engine = { Request: { fetchUI: vi.fn() } };
        try {
            const { connector } = createConnector(() => json({}));
            await connector.initialize();
            expect(Engine.Request.fetchUI).not.toHaveBeenCalled();
            expect(connector.serverNetwork).toEqual(['https://uploads.mangadex.org/data/']);
        } finally {
            delete globalThis.Engine;
        }
    });

    describe('the images', () => {
        const NODE = PAYLOAD.networkNode + PAYLOAD.hash + '/' + PAYLOAD.file;
        const UPLOADS = 'https://uploads.mangadex.org/data/' + PAYLOAD.hash + '/' + PAYLOAD.file;

        it('should come from the node of MangaDex@Home of the chapter first, as the application', async () => {
            const { connector, requests } = createConnector(() => image());
            const result = await connector._handleConnectorURI(PAYLOAD);
            expect(requests.map((request) => request.url)).toEqual([NODE]);
            expect(requests[0].headers.get('x-user-agent')).toBe('RakKomik (MangaDex connector)');
            expect(result.mimeType).toBe('image/png');
            expect([...result.data]).toEqual([...PNG]);
        });

        it.each([
            ['cannot be reached', () => Promise.reject(new TypeError('Failed to fetch'))],
            ['answers with an error', () => new Response('', { status: 503 })],
            ['answers with the page of a bot challenge', () => challenge()],
        ])('should come from uploads.mangadex.org when the node %s', async (_, failing) => {
            const { connector, requests } = createConnector((url) =>
                url === NODE ? failing() : image(),
            );
            const result = await connector._handleConnectorURI(PAYLOAD);
            expect(requests.map((request) => request.url)).toEqual([NODE, UPLOADS]);
            expect([...result.data]).toEqual([...PNG]);
        });

        it('should fail, naming the node, when no server hands out the image', async () => {
            const { connector, requests } = createConnector((url) =>
                url === NODE ? Promise.reject(new TypeError('Failed to fetch')) : challenge(),
            );
            await expect(connector._handleConnectorURI(PAYLOAD)).rejects.toThrow(
                'Failed to download image file from MangaDex@Home network!\n' + PAYLOAD.networkNode,
            );
            expect(requests).toHaveLength(2);
        });
    });
});

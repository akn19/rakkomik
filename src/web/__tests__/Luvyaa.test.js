// @vitest-environment happy-dom
// Luvyaa (v6.luvyaa.co, which luvyaa.co redirected to on 2026-12-12): a website of the Mangastream family whose domain
// luvyaa.co leads to (and is a setting), and whose page of a manga names the chapters for the members of Premium in a
// script (`lockedUrls`), as the extension of Keiyoushi (id/Luvyaa) reads it. The page goes through fetchDOM as in the
// application.

let Luvyaa = null;

beforeAll(async () => {
    Luvyaa = (await import('../mjs/connectors/Luvyaa.mjs')).default;
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

// the website: every request gets a page with this body, every address that was asked is kept
function site(body) {
    const requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            requests.push(request.url);
            return new Response(
                `<html><head><title>Luvyaa</title></head><body>${body}</body></html>`,
                {
                    headers: { 'content-type': 'text/html; charset=utf-8' },
                },
            );
        }),
    );
    return requests;
}

const chapter = (number) => `
    <li><div class="eph-num"><a href="https://v6.luvyaa.co/the-comic-chapter-${number}/">
        <span class="chapternum">The Comic Chapter ${number}</span><span class="chapterdate">1 Desember 2026</span>
    </a></div></li>`;

describe('Luvyaa', () => {
    const LOCKED_PAGE = `
        <div id="chapterlist"><ul>${chapter(12)}${chapter(11)}${chapter(10)}</ul></div>
        <script>var lockedUrls = ["https:\\/\\/v6.luvyaa.co\\/the-comic-chapter-12\\/", '/the-comic-chapter-11'];</script>
    `;

    it('should leave out the chapters for the members of Premium, which the page names in a script', async () => {
        const requests = site(LOCKED_PAGE);
        const chapters = await new Luvyaa()._getChapters({
            id: '/manga/the-comic/',
            title: 'The Comic',
        });
        expect(chapters).toEqual([{ id: '/the-comic-chapter-10/', title: 'Chapter 10' }]);
        expect(requests).toEqual(['https://v6.luvyaa.co/manga/the-comic/']);
    });

    it('should show them marked when the setting asks for it', async () => {
        const requests = site(LOCKED_PAGE);
        const connector = new Luvyaa();
        connector.config.showLocked.value = true;

        const chapters = await connector._getChapters({
            id: '/manga/the-comic/',
            title: 'The Comic',
        });

        expect(chapters).toEqual([
            { id: '/the-comic-chapter-12/', title: '🔒 Chapter 12' },
            { id: '/the-comic-chapter-11/', title: '🔒 Chapter 11' },
            { id: '/the-comic-chapter-10/', title: 'Chapter 10' },
        ]);
        expect(requests).toEqual(['https://v6.luvyaa.co/manga/the-comic/']);
    });

    it('should mark no chapter when the page names none', async () => {
        site(`<div id="chapterlist"><ul>${chapter(1)}</ul></div><script>var other = [1];</script>`);
        const chapters = await new Luvyaa()._getChapters({
            id: '/manga/the-comic/',
            title: 'The Comic',
        });
        expect(chapters).toEqual([{ id: '/the-comic-chapter-1/', title: 'Chapter 1' }]);
    });

    it('should follow luvyaa.co to the current domain when it starts, and open the website there', async () => {
        const fetchUI = vi.fn(async () => undefined);
        globalThis.Engine = { Settings: { save: vi.fn() }, Request: { fetchUI } };
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                const response = new Response('<html></html>', { status: 403 });
                // the answer of the current domain, at the end of the redirect (a check of Cloudflare, say)
                Object.defineProperty(response, 'url', { value: 'https://v7.luvyaa.co/' });
                return response;
            }),
        );
        const connector = new Luvyaa();
        await connector.initialize();
        expect(fetch.mock.calls[0][0].url).toBe('https://luvyaa.co/');
        expect(connector.url).toBe('https://v7.luvyaa.co');
        expect(Engine.Settings.save).toHaveBeenCalled();
        expect(fetchUI.mock.calls[0][0].url).toBe('https://v7.luvyaa.co/');
        delete globalThis.Engine;
    });

    it.each([
        [
            'leads to another website',
            () => {
                const response = new Response('');
                Object.defineProperty(response, 'url', { value: 'https://parked.example/' });
                return response;
            },
        ],
        ['cannot be reached', () => Promise.reject(new TypeError('Failed to fetch'))],
    ])('should keep the domain of the setting when luvyaa.co %s', async (_, answer) => {
        globalThis.Engine = {
            Settings: { save: vi.fn() },
            Request: { fetchUI: vi.fn(async () => undefined) },
        };
        vi.stubGlobal('fetch', vi.fn(answer));
        const connector = new Luvyaa();
        await connector.initialize();
        expect(connector.url).toBe('https://v6.luvyaa.co');
        expect(Engine.Settings.save).not.toHaveBeenCalled();
        delete globalThis.Engine;
    });

    it('should follow the domain of the settings, and still take the links of the earlier domains', async () => {
        const requests = site(`<div id="chapterlist"><ul>${chapter(1)}</ul></div>`);
        globalThis.Engine = { Settings: { save: vi.fn() } };
        const connector = new Luvyaa();
        connector.config.url.value = 'https://v7.luvyaa.co/ ';

        await connector._getChapters({ id: '/manga/the-comic/', title: 'The Comic' });

        expect(requests).toEqual(['https://v7.luvyaa.co/manga/the-comic/']);
        for (const link of [
            'https://v7.luvyaa.co/manga/a/',
            'https://v5.luvyaa.co/manga/a/',
            'https://v6.luvyaa.co/x/',
            'https://luvyaa.co/manga/a/',
        ]) {
            expect(connector.canHandleURI(new URL(link))).toBe(true);
        }
        expect(connector.canHandleURI(new URL('https://example.com/manga/a/'))).toBe(false);
        expect(connector.canHandleURI(new URL('https://notluvyaa.co/manga/a/'))).toBe(false);
        delete globalThis.Engine;
    });
});

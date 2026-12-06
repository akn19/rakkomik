// @vitest-environment happy-dom
// Luvyaa (v6.luvyaa.co, which luvyaa.co redirected to on 2026-12-06): a website of the Mangastream family whose domain is
// a setting, and whose page of a manga names the chapters for the members of Premium in a script (`lockedUrls`), as the
// extension of Keiyoushi (id/Luvyaa) reads it. The page goes through fetchDOM as in the application.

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
    it('should mark the chapters for the members of Premium, which the page names in a script', async () => {
        const requests = site(`
            <div id="chapterlist"><ul>${chapter(12)}${chapter(11)}${chapter(10)}</ul></div>
            <script>var lockedUrls = ["https:\\/\\/v6.luvyaa.co\\/the-comic-chapter-12\\/", '/the-comic-chapter-11'];</script>
        `);
        const connector = new Luvyaa();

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
        ]) {
            expect(connector.canHandleURI(new URL(link))).toBe(true);
        }
        expect(connector.canHandleURI(new URL('https://example.com/manga/a/'))).toBe(false);
        delete globalThis.Engine;
    });
});

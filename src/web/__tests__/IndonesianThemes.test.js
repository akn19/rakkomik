// @vitest-environment happy-dom
// Two themes of Indonesian websites, as the multisrc of Keiyoushi read them: the directory of MangaThemesia (/manga/?page=
// n), which the Mangastream template reads when the list on one page is gone (doujinku.org leads /manga/list-mode/ to its
// home page), and the theme of KomikIndo (komikindo.ch, bacakomik.my). The pages go through fetchDOM as in the
// application, where every `img` becomes a `source`. The markup is the one that the websites had on 2026-12-12.

let Doujinku = null;
let KomikIndoId = null;
let BacaKomik = null;
let EventListeners = null;

beforeAll(async () => {
    Doujinku = (await import('../mjs/connectors/Doujinku.mjs')).default;
    KomikIndoId = (await import('../mjs/connectors/KomikIndoId.mjs')).default;
    BacaKomik = (await import('../mjs/connectors/BacaKomik.mjs')).default;
    EventListeners = (await import('../mjs/engine/Enums.mjs')).default.EventListener;
});

let requests = null;

beforeEach(() => {
    globalThis.Engine = {
        Settings: { save: vi.fn(), addEventListener: vi.fn() },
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

// the website: `answer(url)` gives the body of a page
function site(answer) {
    requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            requests.push(request.url);
            return new Response(`<html><body>${answer(new URL(request.url))}</body></html>`, {
                headers: { 'content-type': 'text/html; charset=utf-8' },
            });
        }),
    );
}

const directoryEntry = (slug, title) =>
    `<div class="bs"><div class="bsx"><a href="https://doujinku.org/manga/${slug}/" title="${title}"><div class="limit"><img src="https://doujinku.org/c.jpg"></div><div class="tt">${title}</div></a></div></div>`;

describe('the directory of MangaThemesia', () => {
    it('should be read page by page when the list on one page is gone, all at once when the last page is named', async () => {
        site((url) => {
            if (url.pathname === '/manga/list-mode/') {
                // the website leads its list to its home page, which has no list
                return '<div class="hero">Doujinku</div>';
            }
            const page = Number(url.searchParams.get('page'));
            return `<div class="listupd">${directoryEntry(`a-${page}`, `A ${page}`)}${directoryEntry('same', 'Same')}</div>
                <div class="pagination"><span class="page-numbers current">${page}</span><a class="page-numbers" href="?page=2">2</a><a class="page-numbers" href="?page=3">3</a><a class="next page-numbers" href="?page=${page + 1}">Next</a></div>`;
        });
        const mangas = await new Doujinku()._getMangas();
        expect(mangas).toEqual([
            { id: '/manga/a-1/', title: 'A 1' },
            { id: '/manga/same/', title: 'Same' },
            { id: '/manga/a-2/', title: 'A 2' },
            { id: '/manga/a-3/', title: 'A 3' },
        ]);
        expect(requests[0]).toBe('https://doujinku.org/manga/list-mode/');
        expect(
            requests
                .slice(1)
                .map((request) => new URL(request).search)
                .sort(),
        ).toEqual(['?page=1&order=title', '?page=2&order=title', '?page=3&order=title']);
    });

    it('should follow the link to the next page when the pagination names no last page', async () => {
        site((url) => {
            if (url.pathname === '/manga/list-mode/') {
                return '';
            }
            const page = Number(url.searchParams.get('page'));
            return `<div class="listupd">${directoryEntry(`a-${page}`, `A ${page}`)}</div>${
                page < 3 ? '<div class="hpage"><a class="r" href="#">Next</a></div>' : ''
            }`;
        });
        const mangas = await new Doujinku()._getMangas();
        expect(mangas.map((manga) => manga.title)).toEqual(['A 1', 'A 2', 'A 3']);
    });

    it('should keep the list on one page when the website still has it', async () => {
        site(
            () =>
                '<div id="content"><div class="soralist"><ul><li><a class="series" href="https://doujinku.org/manga/x/">X</a></li></ul></div></div>',
        );
        expect(await new Doujinku()._getMangas()).toEqual([{ id: '/manga/x/', title: 'X' }]);
        expect(requests).toHaveLength(1);
    });
});

describe('the theme of KomikIndo', () => {
    const entry = (slug, title) =>
        `<div class="animepost"><div class="animposx"><a href="https://komikindo.ch/komik/${slug}/"><div class="limit"><img src="x.jpg"></div></a><div class="tt"><h4>${title}</h4></div></div></div>`;

    it('should read the pages of the list, with the path of each website', async () => {
        site((url) => {
            const page = Number((url.pathname.match(/\/page\/(\d+)\//) || [0, 1])[1]);
            return `${entry(`k-${page}`, `Komik ${page}`)}
                <div class="pagination"><span class="page-numbers current">${page}</span><a class="page-numbers" href="#">2</a><a class="next page-numbers" href="#">»</a></div>`;
        });
        expect(await new KomikIndoId()._getMangas()).toEqual([
            { id: '/komik/k-1/', title: 'Komik 1' },
            { id: '/komik/k-2/', title: 'Komik 2' },
        ]);
        expect(requests).toEqual([
            'https://komikindo.ch/daftar-manga/',
            'https://komikindo.ch/daftar-manga/page/2/',
        ]);
        site(() => entry('b', 'B'));
        await new BacaKomik()._getMangas();
        expect(requests).toEqual(['https://bacakomik.my/daftar-komik/']);
    });

    it('should take the chapters of #chapter_list and the images whose alt names the chapter', async () => {
        site((url) =>
            url.pathname.startsWith('/komik/')
                ? `<h1 class="entry-title">Komik Switch On</h1><div id="chapter_list"><ul>
                    <li><span class="lchx"><a href="https://komikindo.ch/switch-on-chapter-2/">Chapter  2</a></span><span class="dt"><a>2 hari yang lalu</a></span></li>
                    <li><span class="lchx"><a href="https://komikindo.ch/switch-on-chapter-1/">Chapter 1</a></span></li></ul></div>`
                : `<div class="img-landmine"><img src="https://komikindo.ch/ad.gif" alt="iklan"></div>
                   <div class="chapter-image"><img data-lazy-src="https://img8.linksaya.com/1.jpg" src="data:image/svg+xml" alt="Switch On Chapter 2"><img src="https://img8.linksaya.com/2.jpg" alt="Switch On Chapter 2"></div>`,
        );
        const connector = new KomikIndoId();
        const manga = await connector._getMangaFromURI(
            new URL('https://komikindo.ch/komik/switch-on/'),
        );
        expect([manga.id, manga.title]).toEqual(['/komik/switch-on/', 'Switch On']);
        expect(await connector._getChapters(manga)).toEqual([
            { id: '/switch-on-chapter-2/', title: 'Chapter 2' },
            { id: '/switch-on-chapter-1/', title: 'Chapter 1' },
        ]);
        expect(await connector._getPages({ id: '/switch-on-chapter-2/' })).toEqual([
            'https://img8.linksaya.com/1.jpg',
            'https://img8.linksaya.com/2.jpg',
        ]);
    });

    it('should send the website as referrer, which its image hosts ask for', () => {
        expect(new KomikIndoId().requestOptions.headers.get('x-referer')).toBe(
            'https://komikindo.ch/',
        );
        expect(new BacaKomik().requestOptions.headers.get('x-referer')).toBe(
            'https://bacakomik.my/',
        );
    });
});

// @vitest-environment happy-dom
// 8 MUSES XXX, as the EightMusesXxx extension of Keiyoushi reads it: a website of Next.js whose data are streams of React
// Server Components, in the scripts of a page (`self.__next_f.push`) or asked for with the header `RSC: 1`. The rows of a
// stream refer to each other (`$<id>`), and a text row (`T<length>,`) counts its length in bytes.

let EightMusesXXX = null;
let EventListeners = null;
let requests = null;

beforeAll(async () => {
    EightMusesXXX = (await import('../mjs/connectors/EightMusesXXX.mjs')).default;
    EventListeners = (await import('../mjs/engine/Enums.mjs')).default.EventListener;
});

beforeEach(() => {
    globalThis.Engine = { Storage: { sanatizePath: (path) => path } };
    // the names of the events that a manga announces on the document
    vi.stubGlobal('EventListener', EventListeners);
});

afterEach(() => {
    vi.unstubAllGlobals();
    delete globalThis.Engine;
});

// the website: `answer(url, request)` gives the body of a page
function site(answer) {
    requests = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (request) => {
            requests.push(request);
            return new Response(answer(new URL(request.url), request), {
                headers: { 'content-type': 'text/html; charset=utf-8' },
            });
        }),
    );
}

// a page that hands its stream to Next.js in pieces
const page = (stream, pagination = '') =>
    `<html><body>${pagination}<script>self.__next_f.push([0])</script>${[
        stream.slice(0, 20),
        stream.slice(20),
    ]
        .map((part) => `<script>self.__next_f.push(${JSON.stringify([1, part])})</script>`)
        .join('')}</body></html>`;

describe('8 MUSES XXX', () => {
    it('should read the comics of the pages of the library, as long as the pagination goes on', async () => {
        site((url) => {
            const number = url.pathname === '/comics' ? 1 : Number(url.pathname.split('/').pop());
            const stream = [
                `0:["$","div",null,{"children":"$L2"}]`,
                `1:T6,héllo`,
                `2:{"items":[{"slug":"c-${number}","name":"Comic ${number}"},"$3"]}`,
                `3:{"slug":"shared","name":"Shared"}`,
            ].join('\n');
            const next = `<nav class="pagination"><a class="pagination-direction" aria-disabled="false">‹</a><a class="pagination-direction" aria-disabled="${number < 2 ? 'false' : 'true'}">›</a></nav>`;
            return page(stream, next);
        });
        expect(await new EightMusesXXX()._getMangas()).toEqual([
            { id: '/comics/c-1', title: 'Comic 1' },
            { id: '/comics/shared', title: 'Shared' },
            { id: '/comics/c-2', title: 'Comic 2' },
        ]);
        expect(requests.map((request) => request.url)).toEqual([
            'https://8muses.xxx/comics',
            'https://8muses.xxx/comics/page/2',
        ]);
    });

    it('should take the chapters and the images of a comic from the data of its page', async () => {
        site((url, request) => {
            expect(request.headers.get('rsc')).toBe('1');
            expect(url.search).toBe('?_rsc');
            const chapter = url.pathname.split('/')[3];
            const comic = chapter
                ? `{"slug":"x","name":"X","pages":[{"label":"cover","image_url":"https://cdn.example/c.jpg"},{"label":"page","image_url":"https://cdn.example/${chapter}-1.jpg"}]}`
                : `{"slug":"x","name":"X","chapters":[{"slug":"one","name":"One"},{"slug":"two","name":"Two"}]}`;
            return `0:["$","main",null,{"page":"$1"}]\n1:{"comic":${comic},"recommendations":[]}\n`;
        });
        const connector = new EightMusesXXX();
        const manga = await connector._getMangaFromURI(new URL('https://8muses.xxx/comics/x'));
        expect([manga.id, manga.title]).toEqual(['/comics/x', 'X']);
        expect(await connector._getChapters(manga)).toEqual([
            { id: '/comics/x/two', title: 'Two' },
            { id: '/comics/x/one', title: 'One' },
        ]);
        expect(await connector._getPages({ id: '/comics/x/two' })).toEqual([
            'https://cdn.example/two-1.jpg',
        ]);
    });
});

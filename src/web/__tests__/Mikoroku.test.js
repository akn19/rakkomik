// Mikoroku: the list comes from the catalog of the website (/api/catalog/metadata), with the date of the last update of
// each series, as the extension of Keiyoushi (id/mikoroku) reads it. The answer here has the shape that the website gave
// on 2026-12-06 (113 series, 87 of them with a date).

let Mikoroku = null;

beforeAll(async () => {
    Mikoroku = (await import('../mjs/connectors/Mikoroku.mjs')).default;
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

describe('Mikoroku', () => {
    it('should take the list from the catalog, with the dates, without drafts, novels and series without a title', async () => {
        const requests = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (request) => {
                requests.push(request);
                return json({
                    exportedAtMs: 1796546393116,
                    manga: [
                        {
                            slug: 'a-manga',
                            title: ' A Manga ',
                            type: 'manga',
                            updatedAt: 1796481546000,
                        },
                        {
                            slug: 'no-date',
                            title: 'No Date',
                            type: null,
                            updatedAt: 0,
                            latestUpdate: 0,
                        },
                        {
                            slug: 'latest',
                            title: 'Latest',
                            type: 'doujinshi',
                            updatedAt: 0,
                            latestUpdate: 1796000000000,
                        },
                        {
                            slug: 'draft',
                            title: 'Draft',
                            type: 'manga',
                            isDraft: true,
                            updatedAt: 1,
                        },
                        { slug: 'novel', title: 'Novel', type: 'light_novel', updatedAt: 1 },
                        { slug: 'web-novel', title: 'Web Novel', type: 'web_novel', updatedAt: 1 },
                        { slug: 'untitled', title: null, type: 'manga' },
                    ],
                });
            }),
        );
        const connector = new Mikoroku();

        const mangas = await connector._getMangas();

        expect(mangas).toEqual([
            { id: '/detail?slug=a-manga', title: 'A Manga', updated: 1796481546000 },
            { id: '/detail?slug=no-date', title: 'No Date', updated: undefined },
            { id: '/detail?slug=latest', title: 'Latest', updated: 1796000000000 },
        ]);
        expect(requests).toHaveLength(1);
        expect(requests[0].url).toBe('https://mikoroku.com/api/catalog/metadata');
        expect(requests[0].headers.get('accept')).toBe('application/json');
    });

    it('should ask the earlier sources when the catalog fails', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => json({ error: 'Bad Gateway' }, 502)),
        );
        const connector = new Mikoroku();
        const sources = vi
            .spyOn(connector, '_getMangasFromSources')
            .mockResolvedValue([{ id: '/detail?slug=x', title: 'X' }]);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        expect(await connector._getMangas()).toEqual([{ id: '/detail?slug=x', title: 'X' }]);
        expect(sources).toHaveBeenCalledTimes(1);
    });

    describe('the chapters', () => {
        // a chapter of a source, as the connector makes it
        const chapterOf = (number, source) => ({
            id: JSON.stringify({ num: String(number), title: `Chapter ${number}`, source }),
            title: `Chapter ${number}`,
        });
        const sourceOf = (chapters) =>
            chapters.map((chapter) => `${chapter.title} ${JSON.parse(chapter.id).source}`);

        function createConnector({ firestore, blogger, extended = [] }) {
            const connector = new Mikoroku();
            vi.spyOn(connector, '_getChaptersFromSDK').mockImplementation(async () => {
                if (firestore instanceof Error) {
                    throw firestore;
                }
                return firestore;
            });
            vi.spyOn(connector, '_getBloggerQueryCandidates').mockImplementation(
                async (manga, slug, wide) =>
                    wide ? ['Kichiku Eiyuu', 'Kichiku Hero'] : ['Kichiku Eiyuu'],
            );
            vi.spyOn(connector, '_getBloggerChapters').mockImplementation(
                async (manga, candidates) =>
                    candidates.includes('Kichiku Eiyuu') ? blogger : extended,
            );
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            return connector;
        }

        const manga = { id: '/detail?slug=kichiku-eiyuu', title: 'Kichiku Eiyuu' };

        it('should take the chapters of Firestore, and the posts of Blogger for the numbers that Firestore lacks', async () => {
            const connector = createConnector({
                firestore: [
                    chapterOf(0, 'firestore'),
                    chapterOf(8.5, 'firestore'),
                    chapterOf(13, 'firestore'),
                ],
                blogger: [chapterOf(13, 'blogger'), chapterOf(14, 'blogger')],
            });

            expect(sourceOf(await connector._getChapters(manga))).toEqual([
                'Chapter 14 blogger',
                'Chapter 13 firestore',
                'Chapter 8.5 firestore',
                'Chapter 0 firestore',
            ]);
        });

        it('should take the posts of Blogger when Firestore fails or has none, with other spellings at last', async () => {
            let connector = createConnector({
                firestore: new Error('SDK'),
                blogger: [chapterOf(1, 'blogger')],
            });
            expect(sourceOf(await connector._getChapters(manga))).toEqual(['Chapter 1 blogger']);

            connector = createConnector({
                firestore: [],
                blogger: [],
                extended: [chapterOf(2, 'blogger')],
            });
            expect(sourceOf(await connector._getChapters(manga))).toEqual(['Chapter 2 blogger']);
            expect(connector._getBloggerChapters).toHaveBeenLastCalledWith(manga, ['Kichiku Hero']);
        });
    });
});

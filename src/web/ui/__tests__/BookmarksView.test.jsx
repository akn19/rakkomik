import { act, fireEvent, screen, within } from '@testing-library/react';
import BookmarksView from '../views/BookmarksView.jsx';
import { addChapter, addManga, createConnector, installEngine } from './support/fakeEngine.js';
import { renderWithProviders } from './support/render.jsx';
import { queryClient } from '../queries.js';

let engine = null;
let site = null;

function bookmark(title, connector = site) {
    const manga = addManga(connector, { title });
    engine.BookmarkManager.addBookmark(manga);
    return manga;
}

// the question that asks to confirm; its button has the same name as the buttons of the rows
function question() {
    return within(screen.getByText('Remove bookmark?').closest('.fixed'));
}

function rows() {
    return screen
        .getAllByTitle(/^Remove /)
        .map((button) => button.closest('.flex').querySelector('.truncate').textContent);
}

beforeEach(() => {
    site = createConnector({ id: 'site', label: 'Site' });
    engine = installEngine({ connectors: [site] });
});

describe('bookmarks view', () => {
    it('should say that there are no bookmarks, and show no list', () => {
        renderWithProviders(<BookmarksView />, { selection: false });
        expect(screen.getByText(/No bookmarks yet/)).toBeTruthy();
        expect(screen.queryByTitle(/^Remove /)).toBeNull();
    });

    it('should list the bookmarks with the website they belong to', () => {
        bookmark('Berserk');
        bookmark('Akira', createConnector({ id: 'other', label: 'Other Site' }));
        renderWithProviders(<BookmarksView />, { selection: false });
        expect(rows()).toEqual(['Akira', 'Berserk']);
        expect(screen.getByText('Other Site')).toBeTruthy();
        expect(screen.getByText('Site')).toBeTruthy();
    });

    it('should ask before it removes a bookmark, and leave everything as it was when that is declined', () => {
        const manga = bookmark('Berserk');
        renderWithProviders(<BookmarksView />, { selection: false });
        fireEvent.click(screen.getByTitle('Remove Berserk'));
        expect(screen.getByText('Remove bookmark?')).toBeTruthy();
        expect(screen.getByText('"Berserk" will be removed from your bookmarks.')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByText('Remove bookmark?')).toBeNull();
        expect(engine.BookmarkManager.deleteBookmark).not.toHaveBeenCalled();
        expect(engine.BookmarkManager.bookmarks).toHaveLength(1);
        expect(manga.title).toBe('Berserk');
        expect(rows()).toEqual(['Berserk']);
    });

    it('should remove the bookmark that was confirmed, and tell so', () => {
        bookmark('Akira');
        const berserk = bookmark('Berserk');
        renderWithProviders(<BookmarksView />, { selection: false });
        fireEvent.click(screen.getByTitle('Remove Berserk'));
        fireEvent.click(question().getByRole('button', { name: 'Remove' }));
        expect(engine.BookmarkManager.deleteBookmark).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ key: { connector: 'site', manga: berserk.id } }),
        );
        expect(screen.getByText('Bookmark removed.')).toBeTruthy();
        expect(screen.queryByText('Remove bookmark?')).toBeNull();
        expect(rows()).toEqual(['Akira']);
    });

    it('should say so when the bookmark was already gone', () => {
        bookmark('Berserk');
        engine.BookmarkManager.deleteBookmark.mockReturnValueOnce(false);
        renderWithProviders(<BookmarksView />, { selection: false });
        fireEvent.click(screen.getByTitle('Remove Berserk'));
        fireEvent.click(question().getByRole('button', { name: 'Remove' }));
        expect(screen.getByText('Bookmark is already gone.')).toBeTruthy();
        expect(screen.queryByText('Remove bookmark?')).toBeNull();
    });

    it('should report a failure to remove, and close the question', () => {
        bookmark('Berserk');
        engine.BookmarkManager.deleteBookmark.mockImplementationOnce(() => {
            throw new Error('disk is full');
        });
        renderWithProviders(<BookmarksView />, { selection: false });
        fireEvent.click(screen.getByTitle('Remove Berserk'));
        fireEvent.click(question().getByRole('button', { name: 'Remove' }));
        expect(screen.getByText('Failed to remove bookmark: disk is full')).toBeTruthy();
        expect(screen.queryByText('Remove bookmark?')).toBeNull();
        expect(rows()).toEqual(['Berserk']);
    });

    it('should show a bookmark that is added while the view is open', () => {
        renderWithProviders(<BookmarksView />, { selection: false });
        expect(screen.getByText(/No bookmarks yet/)).toBeTruthy();
        act(() => {
            bookmark('Berserk');
        });
        expect(rows()).toEqual(['Berserk']);
    });

    it('should show a bookmark that is removed while the view is open', () => {
        const manga = bookmark('Berserk');
        bookmark('Akira');
        renderWithProviders(<BookmarksView />, { selection: false });
        expect(rows()).toEqual(['Akira', 'Berserk']);
        act(() => {
            engine.BookmarkManager.deleteBookmark(
                engine.BookmarkManager.bookmarks.find((entry) => entry.key.manga === manga.id),
            );
        });
        expect(rows()).toEqual(['Akira']);
    });

    it('should show the bookmarks that were imported while the view is open, which the engine announces as a change', () => {
        renderWithProviders(<BookmarksView />, { selection: false });
        act(() => {
            engine.BookmarkManager.bookmarks.push({
                key: { connector: 'site', manga: 'x' },
                title: { connector: 'Site', manga: 'Imported' },
            });
            engine.BookmarkManager.emit('changed', engine.BookmarkManager.bookmarks);
        });
        expect(rows()).toEqual(['Imported']);
    });

    it('should stop listening to the engine when it goes away', () => {
        const { unmount } = renderWithProviders(<BookmarksView />, { selection: false });
        const manager = engine.BookmarkManager;
        const removeEventListener = vi.spyOn(manager, 'removeEventListener');
        unmount();
        expect(removeEventListener.mock.calls.map(([event]) => event).sort()).toEqual([
            'added',
            'changed',
            'removed',
        ]);
    });

    it('should keep the rows apart when two websites have a manga with the same id', () => {
        bookmark('Same', site);
        const other = createConnector({ id: 'other', label: 'Other' });
        const manga = addManga(other, { id: 'm1', title: 'Same (other)' });
        engine.BookmarkManager.addBookmark(manga);
        renderWithProviders(<BookmarksView />, { selection: false });
        expect(
            within(screen.getAllByTitle(/^Remove /)[0].closest('.flex')).getByText(/Same/),
        ).toBeTruthy();
        expect(screen.getAllByTitle(/^Remove /)).toHaveLength(2);
    });
});

describe('bookmarks view for the screen reader', () => {
    it('should head the view, list the bookmarks and name the button of each after its manga', () => {
        engine.BookmarkManager.bookmarks.push(
            {
                key: { connector: 'site', manga: 'm1' },
                title: { connector: 'Site', manga: 'Berserk' },
            },
            {
                key: { connector: 'site', manga: 'm2' },
                title: { connector: 'Site', manga: 'Akira' },
            },
        );
        renderWithProviders(<BookmarksView />, { selection: false });
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Bookmarks');
        expect(screen.getByRole('list').querySelectorAll('li')).toHaveLength(2);
        expect(screen.getByRole('button', { name: 'Remove Berserk' }).textContent).toBe('Remove');
        expect(screen.getByRole('button', { name: 'Remove Akira' })).toBeTruthy();
    });
});

describe('checking the bookmarks for new chapters', () => {
    const checkButton = () => screen.getByRole('button', { name: 'Check for new chapters' });
    const allButton = () => screen.getByRole('button', { name: 'Download all new' });
    const toast = (text) => screen.getByText(text).closest('.pointer-events-auto');
    const rowOf = (title) => screen.getByText(title).closest('li');
    // the line of the view that says what the check found (the toasts are statuses as well)
    const summary = () =>
        within(screen.getByRole('heading', { level: 1 }).parentElement).getByRole('status')
            .textContent;

    // a bookmarked manga with chapters of the given statuses
    function bookmarkWith(title, statuses, connector = site) {
        const manga = bookmark(title, connector);
        statuses.forEach((status, index) =>
            addChapter(manga, { title: `${title} ${index + 1}`, status }),
        );
        return manga;
    }

    // what DownloadManager.addDownload does to the chapter of a job: the status changes in place, the document is told
    function queueLikeTheEngine(chapter) {
        chapter.status = 'queued';
        document.dispatchEvent(new CustomEvent('onChapterStatusChanged', { detail: chapter }));
    }

    async function check() {
        await act(async () => fireEvent.click(checkButton()));
    }

    it('should only show the number of bookmarks before a check, and offer nothing to download', () => {
        bookmarkWith('Berserk', ['available']);
        renderWithProviders(<BookmarksView />, { selection: false });
        expect(summary()).toBe('1 Bookmark(s)');
        expect(checkButton().disabled).toBe(false);
        expect(allButton().disabled).toBe(true);
        expect(screen.queryByText(/^\d+ new$/)).toBeNull();
    });

    it('should ask the website of every bookmark again, and show what is new and what is up to date', async () => {
        const berserk = bookmarkWith('Berserk', ['completed', 'available', 'available']);
        const other = createConnector({ id: 'other', label: 'Other Site' });
        const akira = bookmarkWith('Akira', ['completed', 'offline'], other);
        engine.Connectors.push(other);
        renderWithProviders(<BookmarksView />, { selection: false });
        await check();
        expect(berserk.refreshChapters).toHaveBeenCalledTimes(1);
        expect(akira.refreshChapters).toHaveBeenCalledTimes(1);
        // the manga of the manga list of its website, whose chapter list shares the chapters
        expect(berserk.getChapters).not.toHaveBeenCalled();
        const fresh = within(rowOf('Berserk')).getByRole('button', {
            name: 'Download the 2 new chapter(s) of Berserk',
        });
        expect(fresh.textContent).toBe('2 new');
        expect(fresh.title).toBe(
            '2 chapter(s) of the website are not in the manga directory: download them',
        );
        expect(within(rowOf('Akira')).getByText('Up to date')).toBeTruthy();
        expect(summary()).toBe('2 new chapter(s) in 1 bookmark(s).');
        expect(toast('Found 2 new chapter(s) in 1 bookmark(s).').className).toMatch(/green/);
        expect(allButton().disabled).toBe(false);
        expect(queryClient.getQueryData(['chapters', 'site', berserk.id])).toBe(berserk.chapters);
    });

    it('should show its progress while it runs, and not run twice', async () => {
        const answers = [];
        const berserk = bookmarkWith('Berserk', ['available']);
        berserk.refreshChapters.mockImplementation((callback) =>
            answers.push(() => callback(null, berserk.chapters)),
        );
        bookmarkWith('Akira', ['available']);
        renderWithProviders(<BookmarksView />, { selection: false });
        await check();
        // one website at a time: Akira was checked, Berserk is still on its way
        expect(summary()).toBe('Checking 1 of 2 bookmark(s)…');
        expect(within(rowOf('Berserk')).getByText('Checking…')).toBeTruthy();
        expect(within(rowOf('Akira')).getByText('1 new')).toBeTruthy();
        expect(checkButton().disabled).toBe(true);
        expect(allButton().disabled).toBe(true);
        await act(async () => answers[0]());
        expect(summary()).toBe('2 new chapter(s) in 2 bookmark(s).');
        expect(checkButton().disabled).toBe(false);
        expect(berserk.refreshChapters).toHaveBeenCalledTimes(1);
    });

    it('should say which bookmarks could not be checked, and why', async () => {
        const berserk = bookmarkWith('Berserk', ['available']);
        berserk.refreshChapters.mockImplementation((callback) =>
            callback(new Error('HTTP 503'), berserk.chapters),
        );
        renderWithProviders(<BookmarksView />, { selection: false });
        await check();
        const failed = within(rowOf('Berserk')).getByText('Check failed');
        expect(failed.title).toBe('HTTP 503');
        expect(screen.queryByText('1 new')).toBeNull();
        expect(toast('No new chapters. 1 bookmark(s) could not be checked.').className).toMatch(
            /red/,
        );
    });

    it('should check a bookmark whose manga is not in the manga list of its website through the bookmarks', async () => {
        const manga = addManga(createConnector({ id: 'site', label: 'Site' }), {
            id: 'gone',
            title: 'Vagabond',
        });
        addChapter(manga, { status: 'available' });
        engine.BookmarkManager.addBookmark(manga);
        engine.Connectors.push(
            createConnector({ id: 'bookmarks', label: 'Bookmarks', mangas: [manga] }),
        );
        renderWithProviders(<BookmarksView />, { selection: false });
        await check();
        expect(manga.refreshChapters).toHaveBeenCalledTimes(1);
        expect(within(rowOf('Vagabond')).getByText('1 new')).toBeTruthy();
    });

    it('should download the new chapters of one bookmark, and count them no more', async () => {
        const berserk = bookmarkWith('Berserk', ['completed', 'available', 'available']);
        engine.DownloadManager.addDownload.mockImplementation(queueLikeTheEngine);
        renderWithProviders(<BookmarksView />, { selection: false });
        await check();
        fireEvent.click(within(rowOf('Berserk')).getByText('2 new'));
        expect(engine.DownloadManager.addDownload.mock.calls.map(([chapter]) => chapter)).toEqual(
            berserk.chapters.slice(1),
        );
        expect(toast('Queued 2 chapter(s).').className).toMatch(/green/);
        expect(within(rowOf('Berserk')).getByText('Up to date')).toBeTruthy();
        expect(allButton().disabled).toBe(true);
    });

    it('should ask before it downloads the new chapters of every bookmark', async () => {
        const berserk = bookmarkWith('Berserk', ['available', 'completed']);
        const akira = bookmarkWith('Akira', ['available', 'available']);
        engine.DownloadManager.addDownload.mockImplementation(queueLikeTheEngine);
        renderWithProviders(<BookmarksView />, { selection: false });
        await check();
        fireEvent.click(allButton());
        const dialog = within(screen.getByText('Download all new chapters?').closest('.fixed'));
        expect(dialog.getByText('3 new chapter(s) of 2 bookmark(s) will be queued.')).toBeTruthy();
        expect(engine.DownloadManager.addDownload).not.toHaveBeenCalled();
        fireEvent.click(dialog.getByRole('button', { name: 'Download' }));
        expect(engine.DownloadManager.addDownload.mock.calls.map(([chapter]) => chapter)).toEqual([
            ...akira.chapters,
            berserk.chapters[0],
        ]);
        expect(toast('Queued 3 chapter(s).').className).toMatch(/green/);
        expect(summary()).toBe('0 new chapter(s) in 0 bookmark(s).');
    });

    it('should say why nothing was downloaded', async () => {
        bookmarkWith('Berserk', ['available']);
        engine.DownloadManager.addDownload.mockImplementation(() => {
            throw new Error(
                'Set the manga directory in the settings first: the downloads are stored there.',
            );
        });
        renderWithProviders(<BookmarksView />, { selection: false });
        await check();
        fireEvent.click(within(rowOf('Berserk')).getByText('1 new'));
        expect(
            toast(
                'Nothing was downloaded: Set the manga directory in the settings first: the downloads are stored there.',
            ).className,
        ).toMatch(/red/);
    });

    it('should keep the results while the view is not shown', async () => {
        bookmarkWith('Berserk', ['available']);
        const { unmount } = renderWithProviders(<BookmarksView />, { selection: false });
        await check();
        unmount();
        renderWithProviders(<BookmarksView />, { selection: false });
        expect(within(rowOf('Berserk')).getByText('1 new')).toBeTruthy();
        expect(summary()).toBe('1 new chapter(s) in 1 bookmark(s).');
    });
});

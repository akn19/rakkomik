import { getEngine } from './engine.js';
import { fetchMangaList, getConnector, queryClient, resolveManga } from './queries.js';

// websites that are asked at the same time; the bookmarks of one website are checked one after the other, so that no
// website gets more than one request for chapters at a time
const WEBSITES_AT_ONCE = 3;

const NO_CHECK = Object.freeze({ running: false, checked: 0, total: 0, results: {} });

// the check of the bookmarks of an engine: it goes on, and its results stay, while the user looks at other views
const checks = new WeakMap();

function checkOf(manager) {
    let check = checks.get(manager);
    if (!check) {
        check = { state: NO_CHECK, listeners: new Set() };
        checks.set(manager, check);
    }
    return check;
}

function bookmarkManager() {
    try {
        return getEngine().BookmarkManager;
    } catch {
        return undefined;
    }
}

function update(check, changes) {
    check.state = { ...check.state, ...changes };
    check.listeners.forEach((listener) => listener());
}

/**
 * The state of the check, for `useSyncExternalStore`: whether it runs, how many bookmarks are checked of how many, and the
 * result of each bookmark by its key (the chapters of its manga, or the error of the check).
 */
export function getBookmarkCheck() {
    const manager = bookmarkManager();
    return manager ? checkOf(manager).state : NO_CHECK;
}

export function subscribeBookmarkCheck(listener) {
    const manager = bookmarkManager();
    if (!manager) {
        return () => undefined;
    }
    const { listeners } = checkOf(manager);
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function keyOf(bookmark) {
    return `${bookmark.key.connector}/${bookmark.key.manga}`;
}

/**
 * The chapters of a checked bookmark that are on the website but not in the manga directory (nor queued).
 */
export function newChaptersOf(result) {
    return result && result.chapters
        ? result.chapters.filter((chapter) => chapter.status === 'available')
        : [];
}

// The manga of a bookmark: the one of the manga list of its website, whose chapters the chapter list shows too (a chapter
// that is queued here is not offered there again); otherwise the one of the bookmarks connector.
async function mangaOf(bookmark) {
    const { connector: connectorId, manga: mangaId } = bookmark.key;
    try {
        return await resolveManga(connectorId, mangaId);
    } catch {
        const mangas =
            queryClient.getQueryData(['mangas', 'bookmarks']) ||
            (await fetchMangaList(getConnector('bookmarks')));
        const manga = mangas.find(
            (entry) =>
                entry.connector &&
                entry.connector.id === connectorId &&
                String(entry.id) === String(mangaId),
        );
        if (!manga) {
            throw new Error(`"${bookmark.title.manga}" is not bookmarked any more!`);
        }
        return manga;
    }
}

function refreshChapters(manga) {
    return new Promise((resolve, reject) => {
        manga.refreshChapters((error, chapters) => (error ? reject(error) : resolve(chapters)));
    });
}

async function checkBookmark(check, bookmark) {
    let result = null;
    try {
        const manga = await mangaOf(bookmark);
        const chapters = await refreshChapters(manga);
        // the chapter list of the manga shows the new chapters as well
        queryClient.setQueryData(['chapters', manga.connector.id, String(manga.id)], chapters);
        result = { manga, chapters };
    } catch (error) {
        result = { error };
    }
    update(check, {
        checked: check.state.checked + 1,
        results: { ...check.state.results, [keyOf(bookmark)]: result },
    });
}

/**
 * Ask the websites for the chapters of the bookmarked mangas, all of them again.
 * @returns {Promise<object|null>} what was found: `found` new chapters in `mangas` bookmarks, `failed` bookmarks that could
 * not be checked; null when a check runs already
 */
export async function checkBookmarks(bookmarks) {
    const manager = bookmarkManager();
    if (!manager) {
        throw new Error('The bookmarks are not loaded yet!');
    }
    const check = checkOf(manager);
    if (check.state.running) {
        return null;
    }
    update(check, { running: true, checked: 0, total: bookmarks.length, results: {} });
    const websites = new Map();
    for (const bookmark of bookmarks) {
        const list = websites.get(bookmark.key.connector) || [];
        list.push(bookmark);
        websites.set(bookmark.key.connector, list);
    }
    const queue = [...websites.values()];
    const worker = async () => {
        for (let list = queue.shift(); list; list = queue.shift()) {
            for (const bookmark of list) {
                await checkBookmark(check, bookmark);
            }
        }
    };
    try {
        await Promise.all(Array.from({ length: Math.min(WEBSITES_AT_ONCE, queue.length) }, worker));
    } finally {
        update(check, { running: false });
    }
    const results = bookmarks.map((bookmark) => check.state.results[keyOf(bookmark)]);
    const counts = results.map((result) => newChaptersOf(result).length);
    return {
        found: counts.reduce((sum, count) => sum + count, 0),
        mangas: counts.filter((count) => count > 0).length,
        failed: results.filter((result) => result && result.error).length,
    };
}

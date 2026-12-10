import React from 'react';
import {
    getBookmarks,
    subscribeBookmarks,
    deleteBookmark,
    subscribeChapterStatus,
} from '../engine.js';
import { addChapterDownloads } from '../queries.js';
import {
    checkBookmarks,
    getBookmarkCheck,
    keyOf,
    newChaptersOf,
    subscribeBookmarkCheck,
} from '../bookmarkUpdates.js';
import { useToast } from '../notify.jsx';
import { ConfirmDialog } from '../dialog.jsx';

const BUTTON =
    'shrink-0 rounded border border-zinc-300 px-2 py-1 text-xs text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-600 dark:text-zinc-400 dark:hover:border-zinc-500 dark:hover:text-zinc-100';

function checkedText(summary) {
    const parts = [
        summary.found > 0
            ? `Found ${summary.found} new chapter(s) in ${summary.mangas} bookmark(s).`
            : 'No new chapters.',
    ];
    if (summary.failed > 0) {
        parts.push(`${summary.failed} bookmark(s) could not be checked.`);
    }
    return parts.join(' ');
}

export default function BookmarksView() {
    const { notify } = useToast();
    const bookmarks = React.useSyncExternalStore(subscribeBookmarks, getBookmarks);
    const check = React.useSyncExternalStore(subscribeBookmarkCheck, getBookmarkCheck);
    // the chapters change their status in place when they are queued: the counts are drawn again
    const [, redraw] = React.useReducer((count) => count + 1, 0);
    React.useEffect(() => subscribeChapterStatus(redraw), []);
    const [pending, setPending] = React.useState(null);
    const [confirmAll, setConfirmAll] = React.useState(false);

    const fresh = (bookmark) => newChaptersOf(check.results[keyOf(bookmark)]);
    const withNew = bookmarks.filter((bookmark) => fresh(bookmark).length > 0);
    const allNew = withNew.flatMap(fresh);

    const confirmDelete = () => {
        if (!pending) {
            return;
        }
        try {
            if (deleteBookmark(pending)) {
                notify('Bookmark removed.', 'success');
            } else {
                notify('Bookmark is already gone.', 'info');
            }
        } catch (error) {
            notify(`Failed to remove bookmark: ${error.message}`, 'error');
        } finally {
            setPending(null);
        }
    };

    const runCheck = async () => {
        try {
            const summary = await checkBookmarks(bookmarks);
            if (summary) {
                notify(
                    checkedText(summary),
                    summary.found > 0 ? 'success' : summary.failed > 0 ? 'error' : 'info',
                );
            }
        } catch (error) {
            notify(`The bookmarks could not be checked: ${error.message}`, 'error');
        }
    };

    const download = (chapters) => {
        try {
            addChapterDownloads(chapters);
            notify(`Queued ${chapters.length} chapter(s).`, 'success');
        } catch (error) {
            // no manga directory in the settings: nothing is queued
            notify(`Nothing was downloaded: ${error.message}`, 'error');
        }
    };

    if (!bookmarks.length) {
        return (
            <div className="mx-auto max-w-3xl rounded-lg border border-zinc-200 bg-white p-8 text-center dark:border-zinc-700 dark:bg-zinc-900">
                <h1 className="sr-only">Bookmarks</h1>
                <p className="text-sm text-zinc-500 dark:text-zinc-400">
                    No bookmarks yet. Bookmark manga from the library to find them here.
                </p>
            </div>
        );
    }

    let status = `${bookmarks.length} Bookmark(s)`;
    if (check.running) {
        status = `Checking ${check.checked} of ${check.total} bookmark(s)…`;
    } else if (check.total > 0) {
        status = `${allNew.length} new chapter(s) in ${withNew.length} bookmark(s).`;
    }

    return (
        <div className="mx-auto max-w-3xl pb-8">
            <h1 className="sr-only">Bookmarks</h1>
            <div className="mb-3 flex items-center justify-between gap-2">
                <p role="status" className="text-xs text-zinc-700 dark:text-zinc-400">
                    {status}
                </p>
                <div className="flex gap-2">
                    <button
                        type="button"
                        title="Ask the websites for the chapters of every bookmark"
                        disabled={check.running}
                        onClick={runCheck}
                        className={BUTTON}
                    >
                        Check for new chapters
                    </button>
                    <button
                        type="button"
                        title="Download the new chapters of every bookmark"
                        disabled={check.running || allNew.length === 0}
                        onClick={() => setConfirmAll(true)}
                        className={BUTTON}
                    >
                        Download all new
                    </button>
                </div>
            </div>
            <ul className="space-y-2">
                {bookmarks.map((bookmark) => {
                    const result = check.results[keyOf(bookmark)];
                    const chapters = fresh(bookmark);
                    let state = null;
                    if (!result) {
                        state = check.running ? (
                            <span className="shrink-0 text-xs text-zinc-700 dark:text-zinc-400">
                                Checking…
                            </span>
                        ) : null;
                    } else if (result.error) {
                        state = (
                            <span
                                title={result.error.message || String(result.error)}
                                className="shrink-0 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-800 uppercase dark:bg-red-950 dark:text-red-300"
                            >
                                Check failed
                            </span>
                        );
                    } else if (chapters.length > 0) {
                        state = (
                            <button
                                type="button"
                                title={`${chapters.length} chapter(s) of the website are not in the manga directory: download them`}
                                aria-label={`Download the ${chapters.length} new chapter(s) of ${bookmark.title.manga}`}
                                onClick={() => download(chapters)}
                                className="shrink-0 rounded bg-green-100 px-1.5 py-0.5 text-[10px] font-medium text-green-800 uppercase hover:bg-green-200 dark:bg-green-950 dark:text-green-300 dark:hover:bg-green-900"
                            >
                                {chapters.length} new
                            </button>
                        );
                    } else {
                        state = (
                            <span className="shrink-0 text-xs text-zinc-700 dark:text-zinc-400">
                                Up to date
                            </span>
                        );
                    }
                    return (
                        <li
                            key={keyOf(bookmark)}
                            className="flex items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-700 dark:bg-zinc-900"
                        >
                            <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium">
                                    {bookmark.title.manga}
                                </p>
                                <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                                    {bookmark.title.connector}
                                </p>
                            </div>
                            {state}
                            <button
                                type="button"
                                title={`Remove ${bookmark.title.manga}`}
                                aria-label={`Remove ${bookmark.title.manga}`}
                                onClick={() => setPending(bookmark)}
                                className="shrink-0 rounded border border-zinc-300 px-2 py-1 text-xs text-zinc-600 hover:border-red-300 hover:text-red-600 dark:border-zinc-600 dark:text-zinc-400 dark:hover:border-red-800 dark:hover:text-red-400"
                            >
                                Remove
                            </button>
                        </li>
                    );
                })}
            </ul>
            <ConfirmDialog
                open={pending !== null}
                title="Remove bookmark?"
                message={
                    pending ? `"${pending.title.manga}" will be removed from your bookmarks.` : ''
                }
                confirmLabel="Remove"
                onConfirm={confirmDelete}
                onCancel={() => setPending(null)}
            />
            <ConfirmDialog
                open={confirmAll}
                title="Download all new chapters?"
                message={`${allNew.length} new chapter(s) of ${withNew.length} bookmark(s) will be queued.`}
                confirmLabel="Download"
                onConfirm={() => {
                    setConfirmAll(false);
                    download(allNew);
                }}
                onCancel={() => setConfirmAll(false)}
            />
        </div>
    );
}

import { hasActiveDownloads, showDesktopNotification, subscribeDownloads } from './engine.js';

/**
 * What the notification says about the downloads that ended since the queue was last empty.
 */
export function finishedNotice(completed, failed) {
    if (failed === 0) {
        return { title: 'Downloads finished', body: `${completed} chapter(s) downloaded.` };
    }
    return {
        title: 'Downloads finished with errors',
        body:
            completed > 0
                ? `${completed} chapter(s) downloaded, ${failed} failed.`
                : `${failed} chapter(s) failed.`,
    };
}

/**
 * Tells the desktop when the download queue is empty again: how many chapters were downloaded, and how many failed, since it
 * was last empty (canceled ones are not counted, and a queue that was only canceled says nothing).
 * @returns {Function} stops watching
 */
export function watchDownloadsFinished(notify = showDesktopNotification) {
    let completed = 0;
    let failed = 0;
    return subscribeDownloads((event) => {
        const status = event.detail && event.detail.status;
        if (status === 'completed') {
            completed++;
        } else if (status === 'failed') {
            failed++;
        }
        // the list of the jobs is up to date when a listener is told (see subscribeDownloads)
        if (completed + failed === 0 || hasActiveDownloads()) {
            return;
        }
        const { title, body } = finishedNotice(completed, failed);
        completed = 0;
        failed = 0;
        notify(title, body);
    });
}

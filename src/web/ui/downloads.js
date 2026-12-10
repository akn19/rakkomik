import React from 'react';
import {
    getDownloadJobs,
    subscribeDownloadJobs,
    cancelDownload,
    cancelAllDownloads,
    clearFailedDownloads,
    retryFailedDownloads,
} from './engine.js';
import { useToast } from './notify.jsx';

/**
 * Live download queue (classic jobs.html parity). Shared by the jobs popup
 * in the shell and the full downloads view.
 */
export function useDownloadJobs() {
    const [jobs, setJobs] = React.useState(() => getDownloadJobs());
    // the list that all the views share: the failed jobs that one of them clears are gone from the others too
    React.useEffect(() => subscribeDownloadJobs(setJobs), []);
    return jobs;
}

export function isFailed(job) {
    return job.status === 'failed';
}

/**
 * Taking the failed downloads off the list, with the message that tells what came of it (shared by the jobs bar and the
 * downloads view).
 */
export function useClearFailedDownloads() {
    const { notify } = useToast();
    return () => {
        try {
            const cleared = clearFailedDownloads();
            if (cleared > 0) {
                notify(`Cleared ${cleared} failed download(s).`, 'success');
            } else {
                notify('No failed download was left to clear.', 'info');
            }
        } catch (error) {
            notify(`Could not clear the failed downloads: ${error.message}`, 'error');
        }
    };
}

/**
 * Downloading the failed chapters again, with the message that tells what came of it (shared by the jobs bar and the
 * downloads view).
 */
export function useRetryFailedDownloads() {
    const { notify } = useToast();
    return () => {
        try {
            const queued = retryFailedDownloads();
            if (queued > 0) {
                notify(`Queued ${queued} failed download(s) again.`, 'success');
            } else {
                notify('No failed download was left to retry.', 'info');
            }
        } catch (error) {
            notify(`Nothing was downloaded again: ${error.message}`, 'error');
        }
    };
}

/**
 * A download that waits or runs can be canceled, one that failed (or is over) cannot.
 */
export function isCancelable(job) {
    return job.status === 'queued' || job.status === 'downloading';
}

/**
 * Canceling downloads, one or all of them, with the messages that tell what came of it (shared by the jobs bar and the
 * downloads view).
 */
export function useCancelDownloads() {
    const { notify } = useToast();
    const cancel = (job) => {
        try {
            if (cancelDownload(job)) {
                notify(`Canceled "${job.labels.chapter}".`, 'success');
            } else {
                notify(`"${job.labels.chapter}" cannot be canceled any more.`, 'info');
            }
        } catch (error) {
            notify(`Cancel failed: ${error.message}`, 'error');
        }
    };
    const cancelAll = () => {
        try {
            const stopped = cancelAllDownloads();
            if (stopped > 0) {
                notify(`Canceled ${stopped} download(s).`, 'success');
            } else {
                notify('No download was left to cancel.', 'info');
            }
        } catch (error) {
            notify(`Cancel failed: ${error.message}`, 'error');
        }
    };
    return { cancel, cancelAll };
}

import React from 'react';
import { restartChapterDownload } from '../engine.js';
import {
    useDownloadJobs,
    useCancelDownloads,
    useClearFailedDownloads,
    useRetryFailedDownloads,
    isCancelable,
    isFailed,
} from '../downloads.js';
import { useToast } from '../notify.jsx';
import { ConfirmDialog } from '../dialog.jsx';

const STATUS_LABEL = {
    unavailable: 'Unavailable',
    offline: 'Offline',
    available: 'Available',
    queued: 'Queued',
    downloading: 'Downloading',
    completed: 'Completed',
    failed: 'Failed',
};

function errorText(job) {
    if (!job.errors || !job.errors.length) {
        return STATUS_LABEL[job.status] || job.status;
    }
    return job.errors.map((error) => error.message || String(error)).join('\n');
}

// a job that is done, well or not, can be downloaded again
function restartable(job) {
    return job.status === 'failed' || job.status === 'completed';
}

export default function DownloadsView() {
    const { notify } = useToast();
    const jobs = useDownloadJobs();
    const { cancel, cancelAll } = useCancelDownloads();
    const clearFailed = useClearFailedDownloads();
    const retryFailed = useRetryFailedDownloads();
    const [confirmRestart, setConfirmRestart] = React.useState(null);
    const [confirmAll, setConfirmAll] = React.useState(false);
    const active = jobs.filter(isCancelable);
    const failed = jobs.filter(isFailed);

    const restart = (job) => {
        try {
            restartChapterDownload(job.chapter);
            notify(`Restarted download of "${job.labels.chapter}".`, 'success');
        } catch (error) {
            notify(`Restart failed: ${error.message}`, 'error');
        } finally {
            setConfirmRestart(null);
        }
    };

    return (
        <div className="mx-auto max-w-4xl pb-8">
            <h1 className="sr-only">Downloads</h1>
            <div className="mb-3 flex items-center justify-between">
                <p role="status" className="text-xs text-zinc-700 dark:text-zinc-400">
                    {jobs.length} Download(s)
                </p>
                <div className="flex gap-2">
                    <button
                        type="button"
                        title="Download the failed chapters again"
                        disabled={failed.length === 0}
                        onClick={retryFailed}
                        className="rounded border border-zinc-300 px-2 py-1 text-xs text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-600 dark:text-zinc-400 dark:hover:border-zinc-500 dark:hover:text-zinc-100"
                    >
                        Retry failed
                    </button>
                    <button
                        type="button"
                        title="Clear the failed downloads from the list"
                        disabled={failed.length === 0}
                        onClick={clearFailed}
                        className="rounded border border-zinc-300 px-2 py-1 text-xs text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-600 dark:text-zinc-400 dark:hover:border-zinc-500 dark:hover:text-zinc-100"
                    >
                        Clear failed
                    </button>
                    <button
                        type="button"
                        title="Cancel all downloads"
                        disabled={active.length === 0}
                        onClick={() => setConfirmAll(true)}
                        className="rounded border border-zinc-300 px-2 py-1 text-xs text-zinc-600 hover:border-red-300 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-600 dark:text-zinc-400 dark:hover:border-red-800 dark:hover:text-red-400"
                    >
                        Cancel all
                    </button>
                </div>
            </div>
            {!jobs.length && (
                <div className="rounded-lg border border-zinc-200 bg-white p-8 text-center dark:border-zinc-700 dark:bg-zinc-900">
                    <p className="text-sm text-zinc-500 dark:text-zinc-400">
                        The queue is empty. Download chapters from the chapter list.
                    </p>
                </div>
            )}
            <ul className="space-y-2">
                {jobs.map((job, index) => {
                    const progress = Math.min(100, Math.max(0, job.progress || 0));
                    return (
                        <li
                            key={`${job.labels.connector}/${job.labels.manga}/${job.labels.chapter}/${index}`}
                            title={`${job.labels.connector}\n${job.labels.manga}\n${job.labels.chapter}`}
                            className="rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-900"
                        >
                            <div className="flex items-center gap-2">
                                {/* the status; a button only while the job can be downloaded again */}
                                <button
                                    type="button"
                                    title={
                                        restartable(job)
                                            ? 'Click to download again'
                                            : errorText(job)
                                    }
                                    disabled={!restartable(job)}
                                    onClick={() => {
                                        if (restartable(job)) {
                                            setConfirmRestart(job);
                                        }
                                    }}
                                    className={
                                        'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase disabled:cursor-default ' +
                                        (job.status === 'failed'
                                            ? 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300'
                                            : job.status === 'completed'
                                              ? 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300'
                                              : 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300')
                                    }
                                >
                                    {STATUS_LABEL[job.status] || job.status}
                                </button>
                                <div className="min-w-0 flex-1">
                                    <p className="truncate text-sm font-medium">
                                        {job.labels.manga}
                                    </p>
                                    <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                                        {job.labels.chapter} — {job.labels.connector}
                                    </p>
                                </div>
                                <span
                                    aria-hidden="true"
                                    className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400"
                                >
                                    {Math.round(job.progress || 0)}%
                                </span>
                                {isCancelable(job) && (
                                    <button
                                        type="button"
                                        title="Cancel this download"
                                        aria-label={`Cancel the download of ${job.labels.chapter}`}
                                        onClick={() => cancel(job)}
                                        className="shrink-0 rounded border border-zinc-300 px-2 py-0.5 text-xs text-zinc-600 hover:border-red-300 hover:text-red-600 dark:border-zinc-600 dark:text-zinc-400 dark:hover:border-red-800 dark:hover:text-red-400"
                                    >
                                        Cancel
                                    </button>
                                )}
                            </div>
                            <div
                                role="progressbar"
                                aria-label={`Progress of ${job.labels.chapter}`}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={Math.round(progress)}
                                className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700"
                            >
                                <div
                                    className="h-full rounded-full bg-sky-700 dark:bg-sky-400"
                                    style={{ width: `${progress}%` }}
                                />
                            </div>
                            {job.status === 'failed' && job.errors && job.errors.length > 0 && (
                                <p className="mt-1 whitespace-pre-line text-xs text-red-600 dark:text-red-400">
                                    {errorText(job)}
                                </p>
                            )}
                        </li>
                    );
                })}
            </ul>
            <ConfirmDialog
                open={confirmAll}
                title="Cancel all downloads?"
                message={`${active.length} download(s) that wait or run will be stopped.`}
                confirmLabel="Cancel downloads"
                cancelLabel="Keep them"
                onConfirm={() => {
                    setConfirmAll(false);
                    cancelAll();
                }}
                onCancel={() => setConfirmAll(false)}
            />
            <ConfirmDialog
                open={confirmRestart !== null}
                title="Download again?"
                message={
                    confirmRestart ? `"${confirmRestart.labels.chapter}" will be queued again.` : ''
                }
                confirmLabel="Download"
                onConfirm={() => restart(confirmRestart)}
                onCancel={() => setConfirmRestart(null)}
            />
        </div>
    );
}

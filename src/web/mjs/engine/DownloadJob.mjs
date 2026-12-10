export const NO_MANGA_DIRECTORY =
    'Set the manga directory in the settings first: the downloads are stored there.';

/**
 * Whether the manga directory of the settings is set: without it, the downloads would land wherever the application runs.
 */
export function hasMangaDirectory() {
    const directory = Engine.Settings.baseDirectory && Engine.Settings.baseDirectory.value;
    return typeof directory === 'string' && directory.trim() !== '';
}

// a page that does not come within this time fails the job: a stalled connection must not hold the place of the job
const PAGE_TIMEOUT = 120000;
// the statuses of a server that may well have the page a moment later (busy, rate limited, or a gateway between that failed)
const RETRY_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
// the pauses before a page is asked for again; a page that fails once more after the last one fails the job
const RETRY_DELAYS = [1000, 2000, 4000];
// a server that asks for a longer pause (Retry-After) is not waited for: the job fails, and can be downloaded again later
const MAX_RETRY_AFTER = 60000;

/**
 * The pause that the server asks for in the Retry-After header of its answer, in milliseconds (seconds or an HTTP date).
 */
export function retryAfterOf(response) {
    const value = response.headers && response.headers.get && response.headers.get('retry-after');
    if (!value) {
        return undefined;
    }
    if (/^\s*\d+\s*$/.test(value)) {
        return Number(value) * 1000;
    }
    const date = Date.parse(value);
    return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

const events = {
    updated: 'updated',
};

const statusDefinitions = {
    unavailable: 'unavailable', // chapter/manga that cannot be downloaded
    offline: 'offline', // chapter/manga that cannot be downloaded, but exist in manga directory
    available: 'available', // chapter/manga that can be added to the download list
    queued: 'queued', // chapter/manga that is queued for download to the users device
    downloading: 'downloading', // chapter/manga that is currently downloaded to the users device
    completed: 'completed', // chapter/manga that already exist on the users device
    failed: 'failed', // chapter/manga that failed to be downloaded
    canceled: 'canceled', // download that was stopped by the user (only a status of the job: the chapter is what it was before)
};

export default class DownloadJob extends EventTarget {
    // TODO: use dependency injection instead of globals for Engine.Storage, Enums
    constructor(chapter) {
        super();
        this.id = Symbol();
        this.chapter = chapter;
        this.labels = {
            connector: chapter.manga.connector.label,
            manga: chapter.manga.title,
            chapter: chapter.title,
        };
        this.requestOptions = chapter.manga.connector.requestOptions || {};
        // TODO: initialize requestOptions.headers = new Headers() if not set
        this.throttle =
            chapter.manga.connector.config && chapter.manga.connector.config['throttle']
                ? chapter.manga.connector.config['throttle'].value
                : 0;
        this.status = undefined;
        this.progress = 0;
        this.errors = [];
        // the signal of the requests of the pages, and the way to tell the manager that the job is over (see downloadPages)
        this._abort = undefined;
        this._over = undefined;
        // true while the pages are written: the chapter is on the device in a moment, it is too late to stop the job
        this._saving = false;
    }

    /**
     *
     */
    isSame(job) {
        // comparing chapter objects works, because chapters for each manga are cached
        return this.chapter === job.chapter;
        //return ( this.chapter.id === job.chapter.id && this.chapter.manga.id === job.chapter.manga.id && this.chapter.manga.connector.id === job.chapter.manga.connector.id );
    }

    /**
     * Apply a new status for the job and publish the corresponding event.
     */
    setStatus(status) {
        if (status !== this.status) {
            this.status = status;
            this.chapter.setStatus(status);
            // the manga has a folder on the device now: the list knows it without reading the directory again
            const { manga } = this.chapter;
            if (
                status === statusDefinitions.completed &&
                manga.connector &&
                manga.connector.existingMangas
            ) {
                manga.connector.existingMangas[Engine.Storage.sanatizePath(manga.title)] = true;
            }
            this.chapter.manga.updateStatus();
            this.dispatchEvent(new CustomEvent(events.updated, { detail: this }));
        }
    }

    /**
     * Apply a new status for the job and publish the corresponding event.
     */
    setProgress(progress) {
        if (progress !== this.progress) {
            this.progress = progress;
            this.dispatchEvent(new CustomEvent(events.updated, { detail: this }));
        }
    }

    /**
     * Stop the job. A job that waits is simply not downloaded, one that runs stops asking for its pages and gives its place
     * back to the manager. It is too late once the pages are written. The chapter is what it was before the job: on the
     * device when its file is there, available otherwise.
     * @returns {boolean} whether the job was stopped
     */
    cancel() {
        if (
            (this.status !== statusDefinitions.queued &&
                this.status !== statusDefinitions.downloading) ||
            this._saving
        ) {
            return false;
        }
        this.status = statusDefinitions.canceled;
        this.chapter.setStatus(
            this.chapter.manga.isChapterFileExisting(this.chapter)
                ? statusDefinitions.completed
                : statusDefinitions.available,
        );
        this.chapter.manga.updateStatus();
        if (this._abort) {
            this._abort.abort();
        }
        this.dispatchEvent(new CustomEvent(events.updated, { detail: this }));
        if (this._over) {
            this._over();
        }
        return true;
    }

    /**
     *
     */
    downloadPages(directory, callback) {
        // the manager gets the place of the job back when the job is over, once: when it ends, fails or is canceled
        let over = false;
        this._over = () => {
            if (!over) {
                over = true;
                callback();
            }
        };
        this._abort = new AbortController();
        this.setStatus(statusDefinitions.downloading);
        // a job that was queued before the manga directory was emptied in the settings
        if (!hasMangaDirectory()) {
            this.errors.push(new Error(NO_MANGA_DIRECTORY));
            this.setStatus(statusDefinitions.failed);
            this.setProgress(100);
            this._over();
            return;
        }
        this.chapter.getPages((error, data) => {
            // canceled while the connector collected the pages: nothing is downloaded, the place was given back already
            if (this.status === statusDefinitions.canceled) {
                return;
            }
            if (!error && data) {
                // manga pages (a chapter without any is no chapter: it fails below, like a missing list)
                if (data instanceof Array && data.length > 0) {
                    this._downloadPages(data, directory, this._over);
                    return;
                }
            }

            if (error) {
                this.errors.push(error);
            } else {
                this.errors.push(new Error('Page list is empty'));
            }
            this.setStatus(statusDefinitions.failed);
            this.setProgress(100);
            this._over();
        });
    }

    async _wait(delay) {
        return new Promise((resolve) => setTimeout(resolve, delay));
    }

    /**
     * A pause that ends at once, with the reason of the signal, when the job is canceled or another page failed.
     */
    _pause(delay, signal) {
        signal.throwIfAborted();
        return new Promise((resolve, reject) => {
            const stop = () => {
                clearTimeout(timer);
                reject(signal.reason);
            };
            const timer = setTimeout(() => {
                signal.removeEventListener('abort', stop);
                resolve();
            }, delay);
            signal.addEventListener('abort', stop, { once: true });
        });
    }

    /**
     * The pause before a page that was answered with this status is asked for again, or nothing when it is not asked for again.
     */
    _retryDelay(response, attempt) {
        if (!RETRY_STATUSES.has(response.status) || attempt >= RETRY_DELAYS.length) {
            return undefined;
        }
        const asked = retryAfterOf(response);
        if (asked > MAX_RETRY_AFTER) {
            return undefined;
        }
        return Math.max(RETRY_DELAYS[attempt], asked || 0);
    }

    /**
     * Request a page. A page that fails for a moment (the connection broke, or the server is busy or rate limited) is asked
     * for again after a pause, a few times; one that did not answer within the timeout, or that the server does not have, is not.
     */
    async _fetchPage(page, signal) {
        for (let attempt = 0; ; attempt++) {
            const timeout = AbortSignal.timeout(PAGE_TIMEOUT);
            let response;
            try {
                response = await fetch(page, {
                    ...this.requestOptions,
                    signal: AbortSignal.any([signal, timeout]),
                });
            } catch (error) {
                // stopped by the job, or no answer within the timeout: the page is not asked for again
                if (signal.aborted || timeout.aborted || attempt >= RETRY_DELAYS.length) {
                    throw error;
                }
                await this._pause(RETRY_DELAYS[attempt], signal);
                continue;
            }
            if (response.status !== 200) {
                const delay = this._retryDelay(response, attempt);
                if (delay !== undefined) {
                    // the answer is not read: the connection is free for the next request
                    if (response.body && typeof response.body.cancel === 'function') {
                        response.body.cancel().catch(() => undefined);
                    }
                    await this._pause(delay, signal);
                    continue;
                }
                if (!Engine.Settings.ignoreErrorOnDownload.value) {
                    throw new Error(
                        `Page "${page}" returned status: ${response.status} - ${response.statusText}`,
                    );
                }
            }
            return response;
        }
    }

    async _downloadPages(pages, directory, callback) {
        // the requests of the pages share one signal: when a page fails, or the job is canceled, the others are stopped
        const abort = this._abort || new AbortController();
        try {
            const content = Engine.Settings.useSequentialMediaDownloads.value
                ? await this._downloadPagesSequential(pages, abort.signal)
                : await this._downloadPagesConcurrent(pages, abort.signal);
            // canceled while the last pages were on their way: nothing is written
            if (this.status === statusDefinitions.canceled) {
                return;
            }
            this._saving = true;
            await Engine.Storage.saveChapterPages(this.chapter, content);
            this.setProgress(100);
            this.setStatus(statusDefinitions.completed);
            callback();
        } catch (error) {
            abort.abort();
            // a job that was canceled has not failed: the requests that were stopped end with an error of their own
            if (this.status === statusDefinitions.canceled) {
                return;
            }
            this.errors.push(error);
            console.error(error, pages);
            this.setProgress(100);
            this.setStatus(statusDefinitions.failed);
            callback();
        }
    }

    async _downloadPagesSequential(pages, signal = new AbortController().signal) {
        const result = [];
        for (let page of pages) {
            await this._wait(this.throttle);
            // the job was canceled: the pages that are left are not requested
            signal.throwIfAborted();
            const response = await this._fetchPage(page, signal);
            result.push(await response.blob());
            signal.throwIfAborted();
            this.setProgress(this.progress + (pages.length ? 100 / pages.length : 0));
        }
        return result;
    }

    async _downloadPagesConcurrent(pages, signal) {
        const throttle = this.throttle || 50;
        // get data for all pages of chapter
        let promises = pages.map(async (page, index) => {
            await this._wait(index * throttle);
            // a page that comes after a failed one is not requested, and one that is on its way is stopped
            signal.throwIfAborted();
            const response = await this._fetchPage(page, signal);
            // the job has failed already: its progress is not moved on, and nobody is told
            signal.throwIfAborted();
            this.setProgress(this.progress + (pages.length ? 100 / pages.length : 0));
            return response.blob();
        });
        return Promise.all(promises);
    }
}

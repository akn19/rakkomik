// The notification when the download queue is empty again: what it counts, when it is sent, and what it says.
import { finishedNotice, watchDownloadsFinished } from '../downloadsFinished.js';
import {
    addChapter,
    addManga,
    createConnector,
    createDownloadJob,
    installEngine,
} from './support/fakeEngine.js';

let engine = null;
let manga = null;

beforeEach(() => {
    const site = createConnector({ id: 'site', label: 'Site' });
    manga = addManga(site, { title: 'Berserk' });
    engine = installEngine({ connectors: [site] });
});

// a job that the manager announces as queued, and whose status it announces from then on
function announce(title) {
    const job = createDownloadJob(addChapter(manga, { title }), { status: 'queued' });
    engine.DownloadManager.emit('updated', job);
    return job;
}

function end(job, status) {
    job.status = status;
    engine.DownloadManager.emit('updated', job);
}

describe('the text of the notification', () => {
    it.each([
        [1, 0, 'Downloads finished', '1 chapter(s) downloaded.'],
        [12, 0, 'Downloads finished', '12 chapter(s) downloaded.'],
        [10, 2, 'Downloads finished with errors', '10 chapter(s) downloaded, 2 failed.'],
        [0, 3, 'Downloads finished with errors', '3 chapter(s) failed.'],
    ])('should say %i downloaded and %i failed', (completed, failed, title, body) => {
        expect(finishedNotice(completed, failed)).toEqual({ title, body });
    });
});

describe('watching the download queue', () => {
    it('should tell once the queue is empty, with what was downloaded and what failed', () => {
        const notify = vi.fn();
        watchDownloadsFinished(notify);
        const [first, second, third] = ['Chapter 1', 'Chapter 2', 'Chapter 3'].map(announce);
        end(first, 'downloading');
        end(first, 'completed');
        end(second, 'downloading');
        end(second, 'failed');
        // the third one still waits
        expect(notify).not.toHaveBeenCalled();
        end(third, 'downloading');
        end(third, 'completed');
        expect(notify).toHaveBeenCalledExactlyOnceWith(
            'Downloads finished with errors',
            '2 chapter(s) downloaded, 1 failed.',
        );
    });

    it('should count again from nothing for the next downloads', () => {
        const notify = vi.fn();
        watchDownloadsFinished(notify);
        const first = announce('Chapter 1');
        end(first, 'failed');
        const second = announce('Chapter 2');
        end(second, 'completed');
        expect(notify.mock.calls).toEqual([
            ['Downloads finished with errors', '1 chapter(s) failed.'],
            ['Downloads finished', '1 chapter(s) downloaded.'],
        ]);
    });

    it('should not count canceled downloads, and say nothing when all were canceled', () => {
        const notify = vi.fn();
        watchDownloadsFinished(notify);
        const [first, second] = ['Chapter 1', 'Chapter 2'].map(announce);
        end(first, 'canceled');
        end(second, 'canceled');
        expect(notify).not.toHaveBeenCalled();

        const [third, fourth] = ['Chapter 3', 'Chapter 4'].map(announce);
        end(third, 'completed');
        end(fourth, 'canceled');
        expect(notify).toHaveBeenCalledExactlyOnceWith(
            'Downloads finished',
            '1 chapter(s) downloaded.',
        );
    });

    it('should wait for a failed download that is queued again', () => {
        const notify = vi.fn();
        watchDownloadsFinished(notify);
        const [first, second] = ['Chapter 1', 'Chapter 2'].map(announce);
        end(first, 'failed');
        // queued again while the other one still runs: its retry takes the place of the failed job
        const retry = createDownloadJob(first.chapter, { status: 'queued' });
        engine.DownloadManager.emit('updated', retry);
        end(second, 'completed');
        expect(notify).not.toHaveBeenCalled();
        end(retry, 'completed');
        expect(notify).toHaveBeenCalledExactlyOnceWith(
            'Downloads finished with errors',
            '2 chapter(s) downloaded, 1 failed.',
        );
    });

    it('should tell nothing more once it stops watching', () => {
        const notify = vi.fn();
        const stop = watchDownloadsFinished(notify);
        const job = announce('Chapter 1');
        stop();
        end(job, 'completed');
        expect(notify).not.toHaveBeenCalled();
    });

    it('should do nothing without an engine', () => {
        delete window.Engine;
        expect(() => watchDownloadsFinished(vi.fn())()).not.toThrow();
    });
});

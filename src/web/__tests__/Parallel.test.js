// The pages of a list asked for a few at a time (engine/Parallel.mjs): the results in their order, no more running at a
// time than allowed, no more starting in a second than allowed, and a failure that stops what did not start yet.

let Parallel = null;

beforeAll(async () => {
    Parallel = await import('../mjs/engine/Parallel.mjs');
});

afterEach(() => {
    vi.useRealTimers();
});

// a request that ends when `release(item)` is called
function deferredWork() {
    const pending = new Map();
    const started = [];
    const work = vi.fn(
        (item) =>
            new Promise((resolve, reject) => {
                started.push(item);
                pending.set(item, { resolve, reject });
            }),
    );
    return {
        work,
        started,
        release: (item, value = `r${item}`) => pending.get(item).resolve(value),
        fail: (item, error) => pending.get(item).reject(error),
    };
}

describe('inParallel', () => {
    it('should give the results in the order of the items, whatever order they end in', async () => {
        const { work, release } = deferredWork();
        const all = Parallel.inParallel([1, 2, 3], work, { concurrency: 3 });
        await vi.waitFor(() => expect(work).toHaveBeenCalledTimes(3));
        release(3);
        release(1);
        release(2);
        expect(await all).toEqual(['r1', 'r2', 'r3']);
    });

    it('should run no more items at a time than allowed, and start the next one when one ends', async () => {
        const { work, started, release } = deferredWork();
        const all = Parallel.inParallel([1, 2, 3, 4, 5], work, { concurrency: 2 });
        await vi.waitFor(() => expect(started).toEqual([1, 2]));
        release(2);
        await vi.waitFor(() => expect(started).toEqual([1, 2, 3]));
        release(1);
        release(3);
        await vi.waitFor(() => expect(started).toEqual([1, 2, 3, 4, 5]));
        release(4);
        release(5);
        expect(await all).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
    });

    it('should start no more items in a second than allowed', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.UTC(2026, 11, 6, 12));
        const waits = [];
        const wait = vi.fn(async (ms) => waits.push(Math.round(ms)));
        await Parallel.inParallel([1, 2, 3, 4], async (item) => item, {
            concurrency: 4,
            perSecond: 2,
            wait,
        });
        expect(waits).toEqual([500, 1000, 1500]);
    });

    it('should start nothing more after a failure, and throw it once the running items are done', async () => {
        const { work, started, release, fail } = deferredWork();
        const all = Parallel.inParallel([1, 2, 3, 4], work, { concurrency: 2 });
        const failure = expect(all).rejects.toThrow('page 1 failed');
        await vi.waitFor(() => expect(started).toEqual([1, 2]));
        fail(1, new Error('page 1 failed'));
        release(2);
        await failure;
        expect(started).toEqual([1, 2]);
    });

    it('should give nothing for no items, and number the pages of a list', async () => {
        expect(await Parallel.inParallel([], async () => 1)).toEqual([]);
        expect(Parallel.pagesFrom(2, 5)).toEqual([2, 3, 4, 5]);
        expect(Parallel.pagesFrom(2, 1)).toEqual([]);
    });
});

/**
 * Requests of a connector that do not depend on each other (the pages of a list), a few at a time instead of one after the
 * other: `work(item, index)` runs for every item, `concurrency` at a time, with at most `perSecond` of them starting in a
 * second (the limit of the website). The results come in the order of the items. The first failure keeps the items that
 * did not start yet from starting, and is thrown once the running ones are done.
 * @template T, R
 * @param {T[]} items
 * @param {(item: T, index: number) => Promise<R>} work
 * @param {object} [options]
 * @param {number} [options.concurrency] how many run at the same time (3)
 * @param {number} [options.perSecond] how many start in a second (no limit)
 * @param {(ms: number) => Promise<void>} [options.wait] how to wait (a connector passes its own `wait`)
 * @returns {Promise<R[]>}
 */
export async function inParallel(items, work, options = {}) {
    const { concurrency = 3, perSecond = Infinity } = options;
    const wait = options.wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const results = Array.from({ length: items.length });
    let next = 0;
    let nextStart = 0;
    let failure = null;

    const pace = async () => {
        if (!Number.isFinite(perSecond)) {
            return;
        }
        const now = Date.now();
        const start = Math.max(now, nextStart);
        nextStart = start + 1000 / perSecond;
        if (start > now) {
            await wait(start - now);
        }
    };

    const worker = async () => {
        while (next < items.length && !failure) {
            const index = next++;
            await pace();
            if (failure) {
                return;
            }
            try {
                results[index] = await work(items[index], index);
            } catch (error) {
                failure = failure || error;
            }
        }
    };

    await Promise.all(
        Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker),
    );
    if (failure) {
        throw failure;
    }
    return results;
}

/**
 * The numbers from `first` to `last`, both included (the pages of a list).
 * @param {number} first
 * @param {number} last
 * @returns {number[]}
 */
export function pagesFrom(first, last) {
    return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => first + index);
}

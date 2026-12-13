/**
 * Delta GH-35 (docs/internal/spec/deltas/GH-35-core-close-refused-attach.md)
 * → MODIFIED "Requirement: Rig lifecycle behaviour", bullet "Refused objects
 *   are closed" and the after-close bullet (acceptance item 1). The two
 *   serveS3 scenarios are in packages/s3/test/integration/serve-s3-lifecycle.test.ts.
 *
 * An object `attach` refuses because the rig is closed (or closing) has its
 * `close()` called at most once per rig, best-effort; close errors, a
 * throwing `close` getter, and the rejection of a promise passed after close
 * go to `console.error`; `null` / `undefined` are refused with nothing closed
 * or reported; nothing leaks an unhandled rejection; the refusal itself is
 * unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';
import { createRig, type ProbedResource, type Rig } from '@hochgi/test-kit';

/** The refusal: an `Error` (prototype, name and message compared) whose message is exactly `Harness is closed.`. */
function refusal(): Error {
    return new Error('Harness is closed.');
}

interface Deferred<T> {
    readonly promise: Promise<T>;
    resolve(value: T): void;
    reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

/**
 * A `close()` spy whose promise exists only once it is called, and settles
 * when the test says: a red run that never calls it leaves no rejected
 * promise of the test's own behind.
 */
function controlledClose(): {
    readonly close: Mock<() => Promise<void>>;
    resolve(): void;
    reject(reason: unknown): void;
} {
    const pending: Deferred<void>[] = [];
    const close = vi.fn((): Promise<void> => {
        const d = deferred<void>();
        pending.push(d);
        return d.promise;
    });
    return {
        close,
        resolve: () => pending.forEach((d) => d.resolve()),
        reject: (reason) => pending.forEach((d) => d.reject(reason)),
    };
}

/** Tracks whether `promise` has settled, without leaving a rejection unhandled. */
function track(promise: Promise<unknown>): { readonly settled: boolean } {
    const state = { settled: false };
    const settle = (): void => {
        state.settled = true;
    };
    promise.then(settle, settle);
    return state;
}

/** One macrotask: every pending microtask has run, and Node has reported any unhandled rejection. */
function nextMacrotask(): Promise<void> {
    return new Promise<void>((resolve) => setImmediate(resolve));
}

async function closedRig(): Promise<Rig> {
    const rig = createRig();
    await rig.close();
    return rig;
}

let consoleError: MockInstance<typeof console.error>;

/**
 * Every argument of every `console.error` call, one level deep: a value is
 * "among its arguments" when it is one of them itself (`toContain` is ===).
 */
function consoleErrorArguments(): unknown[] {
    return consoleError.mock.calls.flat();
}

const unhandled: unknown[] = [];
const recordUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
};

// The listener also hides a rejection from Vitest's own report, so afterEach
// fails the test on any that the test did not assert on itself.
beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', recordUnhandled);
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    process.off('unhandledRejection', recordUnhandled);
    consoleError.mockRestore();
    expect(unhandled.splice(0).map(String), 'unhandled rejections during the test').toEqual([]);
});

describe('Rig.attach after close closes what it refuses', () => {
    it('an object attached after close is closed, and attach still throws', async () => {
        const rig = await closedRig();
        const spyC = vi.fn();
        const resource = { reset: vi.fn(), close: spyC };

        expect(() => rig.attach(resource)).toThrow(refusal());
        expect(spyC).toHaveBeenCalledTimes(1);
        // Called as a method, as `rig.close()` calls `adapter.close()`: a class resource's close() reads `this`.
        expect(spyC.mock.contexts[0], '`this` of the refused close() call').toBe(resource);

        // Requirement line: "call that object's close(), best-effort, at most once per rig".
        await nextMacrotask();
        expect(spyC).toHaveBeenCalledTimes(1);
    });

    it('a promise passed after close is closed when it resolves', async () => {
        const rig = await closedRig();
        const spyC = vi.fn();
        const late = deferred<ProbedResource>();

        expect(() => rig.attach(late.promise)).toThrow(refusal());
        expect(spyC).not.toHaveBeenCalled();

        late.resolve({ reset: vi.fn(), close: spyC });
        await late.promise;
        await Promise.resolve();
        expect(spyC).toHaveBeenCalledTimes(1);

        await nextMacrotask();
        expect(spyC).toHaveBeenCalledTimes(1);
    });

    it('a promise passed after close that rejects is reported, not unhandled', async () => {
        const rig = await closedRig();
        const err = new Error('late resource failed to start');
        const late = deferred<ProbedResource>();

        expect(() => rig.attach(late.promise)).toThrow(refusal());
        // No handler of the test's own on `late.promise`: only attach can handle the rejection.
        late.reject(err);
        await nextMacrotask();

        expect(consoleError).toHaveBeenCalledTimes(1);
        expect(consoleError.mock.calls[0]).toContain(err);
        expect(unhandled.splice(0).map(String), 'unhandled rejections').toEqual([]);
    });
});

describe('Rig.attach of a promise attached before close, resolving after close', () => {
    it('a promise attached before close is closed before the rejection', async () => {
        const rig = createRig();
        const closing = controlledClose();
        const late = deferred<ProbedResource>();
        try {
            const p = rig.attach(late.promise);
            const state = track(p);

            await rig.close();
            late.resolve({ reset: vi.fn(), close: closing.close });
            await nextMacrotask();

            expect(closing.close).toHaveBeenCalledTimes(1);
            expect(state.settled, 'p settled while close() was pending').toBe(false);

            closing.resolve();
            await expect(p).rejects.toThrow(refusal());
        } finally {
            closing.resolve();
            await rig.close();
        }
    });

    it('a close error is reported and does not change the refusal', async () => {
        const rig = await closedRig();

        // e1: close() throws synchronously.
        const e1 = new Error('e1: close threw');
        const throwing = vi.fn((): void => {
            throw e1;
        });
        expect(() => rig.attach({ reset: vi.fn(), close: throwing })).toThrow(refusal());
        expect(consoleErrorArguments()).toContain(e1);

        // e2: close() returns a promise that later rejects.
        const e2 = new Error('e2: close rejected');
        const rejecting = controlledClose();
        expect(() => rig.attach({ reset: vi.fn(), close: rejecting.close })).toThrow(refusal());
        expect(rejecting.close).toHaveBeenCalledTimes(1);
        rejecting.reject(e2);
        await nextMacrotask();
        expect(consoleErrorArguments()).toContain(e2);

        // e3: a promise attached before close resolves after close to an object whose close rejects.
        const e3 = new Error('e3: late close rejected');
        const open = createRig();
        try {
            const late = deferred<ProbedResource>();
            const refused = expect(open.attach(late.promise)).rejects.toThrow(refusal());
            await open.close();
            late.resolve({ reset: vi.fn(), close: vi.fn(() => Promise.reject(e3)) });
            await refused;
            expect(consoleErrorArguments()).toContain(e3);
        } finally {
            await open.close();
        }
    });
});

describe('Rig.attach after close: the refusal is otherwise unchanged', () => {
    it('an object without close is refused as before', async () => {
        const rig = await closedRig();

        expect(() => rig.attach({ adapter: {}, probe: {} })).toThrow(refusal());
        await nextMacrotask();
        expect(consoleError).not.toHaveBeenCalled();
    });

    it('an object already attached is not closed again', async () => {
        const rig = createRig();
        const r = { reset: vi.fn(), close: vi.fn() };
        try {
            rig.attach(r);
            await rig.close();

            expect(() => rig.attach(r)).toThrow(refusal());
            await nextMacrotask();
            expect(r.close).toHaveBeenCalledTimes(1);
        } finally {
            await rig.close();
        }
    });

    it('a promise attached before close that rejects is unchanged', async () => {
        const rig = createRig();
        const err = new Error('resource failed to start');
        const late = deferred<ProbedResource>();
        try {
            const rejected = expect(rig.attach(late.promise)).rejects.toBe(err);
            await rig.close();
            late.reject(err);
            await rejected;

            await nextMacrotask();
            expect(consoleError).not.toHaveBeenCalled();
        } finally {
            await rig.close();
        }
    });
});

/** Recursion bound for a `close()` that re-attaches itself: a red run fails on the call count, not a stack overflow. */
const REATTACH_BOUND = 3;

describe('Rig.attach refuses while closing, and closes a refused object at most once', () => {
    it('attach while rig.close() is still running', async () => {
        const rig = createRig();
        const holding = controlledClose();
        rig.attach({ reset: vi.fn(), close: holding.close });
        const closing = rig.close();
        try {
            // GIVEN: rig.close() is waiting on the attached resource's pending close().
            expect(holding.close).toHaveBeenCalledTimes(1);
            const state = track(closing);
            await nextMacrotask();
            expect(state.settled, 'rig.close() settled before its resource closed').toBe(false);

            const spyC = vi.fn();
            expect(() => rig.attach({ reset: vi.fn(), close: spyC })).toThrow(refusal());
            expect(spyC).toHaveBeenCalledTimes(1);

            holding.resolve();
            await expect(closing).resolves.toBeUndefined();
        } finally {
            holding.resolve();
            await closing;
        }
    });

    it('an object is closed at most once per rig, even from its own close', async () => {
        const rig = await closedRig();
        const inner: unknown[] = [];
        let closeCalls = 0;
        const close = vi.fn((): void => {
            closeCalls += 1;
            if (closeCalls > REATTACH_BOUND) return;
            // Re-attaches itself and lets the refusal escape; `inner` only records it.
            try {
                rig.attach(r);
            } catch (e) {
                inner.push(e);
                throw e;
            }
        });
        const r = { reset: vi.fn(), close };

        expect(() => rig.attach(r)).toThrow(refusal());
        expect(() => rig.attach(r)).toThrow(refusal());
        await nextMacrotask();

        expect(close).toHaveBeenCalledTimes(1);
        expect(inner).toEqual([refusal()]);
        expect(consoleErrorArguments()).toContain(inner[0]);
    });
});

describe('Rig.attach after close: values it cannot close', () => {
    // Soft assertions: each WHEN is independent, so a red run lists every one that fails.
    it('an unreadable close or a nullish value does not leak a rejection', async () => {
        const rig = await closedRig();

        const e4 = new Error('e4: close getter threw');
        const unreadable = {
            reset: vi.fn(),
            get close(): () => void {
                throw e4;
            },
        };
        expect.soft(() => rig.attach(unreadable)).toThrow(refusal());
        expect.soft(consoleErrorArguments()).toContain(e4);

        consoleError.mockClear();
        // Outside the declared types: `never` casts past them without `any`.
        expect.soft(() => rig.attach(undefined as never)).toThrow(refusal());
        expect.soft(() => rig.attach(null as never)).toThrow(refusal());
        await nextMacrotask();
        expect.soft(consoleError, 'console.error after attach(undefined) / attach(null)').not.toHaveBeenCalled();

        const open = createRig();
        try {
            const late = deferred<ProbedResource>();
            const refused = expect.soft(open.attach(late.promise)).rejects.toThrow(refusal());
            await open.close();
            late.resolve(undefined as never);
            await refused;
        } finally {
            await open.close();
        }

        await nextMacrotask();
        expect(unhandled.splice(0).map(String), 'unhandled rejections').toEqual([]);
    });

    // Soft assertions, as above: the two WHENs are independent.
    it('a then that throws does not replace the refusal', async () => {
        const rig = await closedRig();

        // Requirement line: "… refused with `Harness is closed.` all the same, … and nothing closed",
        // so each value also carries a close() spy that must stay uncalled.
        const e5 = new Error('e5: then getter threw');
        const unreadableThen = {
            reset: vi.fn(),
            close: vi.fn(),
            get then(): never {
                throw e5;
            },
        };
        const e6 = new Error('e6: then threw when called');
        const throwingThen = {
            reset: vi.fn(),
            close: vi.fn(),
            then(): never {
                throw e6;
            },
        };

        expect.soft(() => rig.attach(unreadableThen)).toThrow(refusal());
        expect.soft(() => rig.attach(throwingThen)).toThrow(refusal());
        expect.soft(consoleErrorArguments()).toContain(e5);
        expect.soft(consoleErrorArguments()).toContain(e6);

        await nextMacrotask();
        expect.soft(unreadableThen.close, 'close() of the value whose then getter threw').not.toHaveBeenCalled();
        expect.soft(throwingThen.close, 'close() of the value whose then threw').not.toHaveBeenCalled();
        expect(unhandled.splice(0).map(String), 'unhandled rejections').toEqual([]);
    });
});

/**
 * Rig lifecycle owner: attach/reset/close + cross-probe expectations
 * (sequence, allOf, observation).
 *
 * Per docs/internal/tech-design.md §"Rig Implementation".
 */
import type { Duration } from './duration.js';
import { milliseconds, seconds } from './duration.js';
import { autoDetectClock, type Clock } from './clock.js';
import { errors } from './errors.js';
import type { PendingCallBase, ProbedAdapter, ProbedResource, Selection } from './types.js';

// Helper alias: any selection regardless of pending type.
type AnySelection = Selection<unknown, PendingCallBase<unknown>>;

// ── Cross-probe expectation types ──────────────────────────────────────────

export interface Observation<TCall> {
    readonly kind: 'observe';
    readonly selection: Selection<TCall, PendingCallBase<TCall>>;
}

export function observation<TCall, TPending extends PendingCallBase<TCall>>(
    selection: Selection<TCall, TPending>,
): Observation<TCall> {
    return {
        kind: 'observe',
        selection: selection as unknown as Selection<TCall, PendingCallBase<TCall>>,
    };
}

type SequenceStep = AnySelection | Observation<unknown>;

export type SequenceResult<S extends ReadonlyArray<SequenceStep>> = {
    [K in keyof S]: S[K] extends Selection<infer _T, infer P> ? P : S[K] extends Observation<infer T> ? T : never;
};

export interface RigExpectations {
    sequence<S extends ReadonlyArray<SequenceStep>>(
        steps: S,
        options: { readonly within: Duration },
    ): Promise<SequenceResult<S>>;
    allOf<S extends ReadonlyArray<SequenceStep>>(
        steps: S,
        options: { readonly within: Duration },
    ): Promise<SequenceResult<S>>;
}

// ── Rig ────────────────────────────────────────────────────────────────────

export interface CreateRigOptions {
    readonly clock?: Clock;
    readonly defaultTimeout?: Duration;
    readonly safetyTimeout?: Duration | null;
}

export interface Rig {
    readonly clock: Clock;
    readonly defaultTimeout: Duration;
    readonly safetyTimeout: Duration | null;
    readonly expect: RigExpectations;
    /**
     * Registers a probed adapter, or a lifecycle-only resource (`reset()` +
     * `close()`, no `adapter` / `probe`), for `reset()` and `close()`.
     *
     * Once `close()` has been called, `attach` refuses with a plain `Error`
     * whose message is `Harness is closed.`: a synchronous throw, or, for a
     * promise attached before `close()` that resolves after it, the returned
     * promise's rejection. What it refuses is closed first, best-effort and at
     * most once per rig: not when it has no `close()`, is already attached, or
     * was already refused by this rig. Errors go to `console.error`. On the
     * promise path the rejection comes after that `close()` settles.
     */
    attach<T extends ProbedAdapter<unknown, unknown> | ProbedResource>(adapter: T): T;
    attach<T extends ProbedAdapter<unknown, unknown> | ProbedResource>(adapter: Promise<T>): Promise<T>;
    reset(options?: { keepRules?: boolean }): Promise<void>;
    close(): Promise<void>;
}

interface AttachedAdapter {
    reset?(): Promise<void> | void;
    close?(): Promise<void> | void;
    probe?: {
        resetProbe?(options?: { includeDefaults?: boolean }): void;
        clearCalls?(): void;
    };
}

function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
    return (
        typeof value === 'object' &&
        value !== null &&
        'then' in value &&
        typeof (value as { then?: unknown }).then === 'function'
    );
}

// ── Refused attach ─────────────────────────────────────────────────────────
// What `attach` refuses because the rig is closed is closed first,
// best-effort, at most once per rig; errors go to `console.error`, as
// `rig.close()` reports its own.

interface Refusals {
    /**
     * `attach` on a closed rig: closes the object (not awaited), or the value
     * of a promise once it resolves (a rejection is reported, not left
     * unhandled), and returns the refusal to throw.
     */
    refuse(adapter: unknown): Error;
    /** The value of a promise attached before close that resolved after it: rejects once its `close()` has settled. */
    refuseResolved(value: unknown): Promise<never>;
}

/** One rig's refusals, given its attached list. It remembers what it has refused, so nothing is closed twice. */
function createRefusals(attached: ReadonlyArray<unknown>): Refusals {
    // A Set, not a WeakSet: WeakSet.add throws on a primitive passed past the types. It holds each refused value for the rig's life.
    const refused = new Set<unknown>();

    /**
     * Calls `close()` on a refused value, unless it is nullish, attached
     * (`rig.close()` closes those), already refused, or has no `close`. Marks
     * it refused first, so a `close()` that re-attaches it does not recurse.
     * Reads and calls `close` synchronously, so a throw (or a throwing getter)
     * is reported before this returns; settles once `close()` has, and never
     * rejects.
     */
    async function closeRefused(value: unknown): Promise<void> {
        if (value === null || value === undefined || attached.includes(value) || refused.has(value)) return;
        refused.add(value);
        try {
            // Safe: `value` is non-nullish, so reading `close` is defined; it is called only after the typeof check.
            const target = value as AttachedAdapter;
            const close = target.close;
            if (typeof close === 'function') await close.call(target);
        } catch (e) {
            console.error('Close error of an adapter refused by a closed rig:', e);
        }
    }

    return {
        refuse(adapter) {
            // Reading or calling `then` can throw; that is reported, and the refusal stays the error to throw.
            try {
                if (isPromiseLike(adapter)) {
                    adapter.then(closeRefused, (reason: unknown) =>
                        console.error('Rejection of an adapter promise refused by a closed rig:', reason),
                    );
                } else {
                    void closeRefused(adapter);
                }
            } catch (e) {
                console.error('Then error of an adapter refused by a closed rig:', e);
            }
            return errors.harnessClosed();
        },
        async refuseResolved(value) {
            await closeRefused(value);
            throw errors.harnessClosed();
        },
    };
}

function isObservationStep(step: SequenceStep): step is Observation<unknown> {
    return typeof step === 'object' && step !== null && (step as Observation<unknown>).kind === 'observe';
}

/** The cross-probe expectations behind `rig.expect`: `sequence` and `allOf`. */
function createRigExpectations(): RigExpectations {
    return {
        async sequence<S extends ReadonlyArray<SequenceStep>>(
            steps: S,
            opts: { readonly within: Duration },
        ): Promise<SequenceResult<S>> {
            const start = Date.now();
            const totalMs = opts.within.milliseconds;
            const results: unknown[] = [];

            for (let i = 0; i < steps.length; i++) {
                const step = steps[i];
                const elapsed = Date.now() - start;
                const remaining = totalMs - elapsed;
                if (remaining <= 0) {
                    throw errors.sequenceTimeout(totalMs, i, steps.length, stepLabel(step));
                }
                const stepOptions = { within: milliseconds(remaining) };
                try {
                    if (isObservationStep(step)) {
                        results.push(await step.selection.expect.observe(stepOptions));
                    } else {
                        results.push(await (step as AnySelection).expect.intercept(stepOptions));
                    }
                } catch (err) {
                    // Repackage timeout into a sequence-level diagnostic.
                    if (err instanceof Error && /Timed out/.test(err.message)) {
                        throw errors.sequenceTimeout(totalMs, i, steps.length, stepLabel(step));
                    }
                    throw err;
                }
            }

            return results as SequenceResult<S>;
        },

        async allOf<S extends ReadonlyArray<SequenceStep>>(
            steps: S,
            opts: { readonly within: Duration },
        ): Promise<SequenceResult<S>> {
            const promises = steps.map((step) => {
                if (isObservationStep(step)) {
                    return step.selection.expect.observe({ within: opts.within });
                }
                return (step as AnySelection).expect.intercept({
                    within: opts.within,
                });
            });

            const settled = await Promise.allSettled(promises);
            const unsatisfied: string[] = [];
            let satisfied = 0;
            for (let i = 0; i < settled.length; i++) {
                if (settled[i].status === 'fulfilled') {
                    satisfied += 1;
                } else {
                    unsatisfied.push(stepLabel(steps[i]));
                }
            }
            if (unsatisfied.length > 0) {
                throw errors.allOfTimeout(opts.within.milliseconds, satisfied, steps.length, unsatisfied);
            }
            return settled.map((r) => (r as PromiseFulfilledResult<unknown>).value) as SequenceResult<S>;
        },
    };
}

export function createRig(options?: CreateRigOptions): Rig {
    const clock = options?.clock ?? autoDetectClock();
    const defaultTimeout = options?.defaultTimeout ?? seconds(5);
    const safetyTimeout = options?.safetyTimeout === undefined ? seconds(30) : options.safetyTimeout;

    const adapters: AttachedAdapter[] = [];
    let closed = false;
    const refusals = createRefusals(adapters);

    const expectImpl = createRigExpectations();

    const attachImpl = <T extends ProbedAdapter<unknown, unknown> | ProbedResource>(
        adapter: T | Promise<T>,
    ): T | Promise<T> => {
        if (closed) {
            throw refusals.refuse(adapter);
        }
        if (isPromiseLike(adapter)) {
            return adapter.then((a) => (closed ? refusals.refuseResolved(a) : rig.attach(a)));
        }
        adapters.push(adapter as unknown as AttachedAdapter);
        return adapter;
    };

    const rig: Rig = {
        get clock() {
            return clock;
        },
        get defaultTimeout() {
            return defaultTimeout;
        },
        get safetyTimeout() {
            return safetyTimeout;
        },
        get expect() {
            return expectImpl;
        },

        attach: attachImpl as Rig['attach'],

        async reset(options?: { keepRules?: boolean }) {
            if (closed) throw errors.harnessClosed();
            const keepRules = options?.keepRules ?? false;
            for (const adapter of adapters) {
                if (typeof adapter.reset === 'function') {
                    await adapter.reset();
                }
                if (keepRules) {
                    // Only clear call history; preserve user-installed rules.
                    adapter.probe?.clearCalls?.();
                } else {
                    adapter.probe?.resetProbe?.();
                }
            }
        },

        async close() {
            if (closed) return;
            closed = true;
            // Reverse-registration order.
            const errs: unknown[] = [];
            for (let i = adapters.length - 1; i >= 0; i--) {
                const adapter = adapters[i];
                if (typeof adapter.close === 'function') {
                    try {
                        await adapter.close();
                    } catch (e) {
                        errs.push(e);
                    }
                }
            }
            if (errs.length > 0) {
                // Don't fail close on adapter errors; surface via console.
                // Test authors who want strict close behavior can wrap.
                // eslint-disable-next-line no-console
                console.error('Adapter close errors:', errs);
            }
        },
    };

    return rig;
}

function stepLabel(step: SequenceStep): string {
    // Selection has a private filter chain — we can't read its label without
    // exposing it. For now, distinguish step kind only.
    if (isObservationStep(step)) return '<observation>';
    return '<intercept>';
}

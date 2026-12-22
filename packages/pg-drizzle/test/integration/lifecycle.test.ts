/**
 * Delta P14 → "Requirement: Maintenance path is unprobed",
 * "Requirement: Lifecycle" and "Requirement: Notifications on the same
 * instance". Delta P15 → MODIFIED "Requirement: Lifecycle (pg-drizzle.md)":
 * the six close-with-pending-calls scenarios.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type { PGlite } from '@electric-sql/pglite';
import { createRig, milliseconds, seconds } from '@hochgi/test-kit';
import { createProbedDrizzleAdapter } from '@hochgi/test-kit-pg-drizzle';
import { chainMessages, createItemsRig, items, rejectionOf, tick, track, type ItemsRig } from './fixtures.js';

const within = milliseconds(2_000);

/** The scenarios' bound on `rig.close()`: past it the test fails instead of hanging to the test timeout. */
const CLOSE_BOUND_MS = 5_000;

/** How long a pending SUT call may take to settle once `rig.close()` has resolved. */
const SETTLE_BOUND_MS = 2_000;

/** How long after `rig.close()` resolves a call held outside a transaction must still be unsettled. */
const UNSETTLED_WINDOW_MS = 500;

const CLOSED_WHILE_PENDING = 'pg-drizzle: closed while this call was pending';

/** Core's `errors.harnessClosed()`: a statement that reaches a disposed probe. */
const HARNESS_CLOSED = 'Harness is closed.';

/** Core's `errors.closeWithUnsettledWaiters(1)`: what a disposed probe rejects its one waiter with. */
const ONE_UNSETTLED_WAITER = 'Harness closed with 1 unsettled waiter(s).';

let ctx: ItemsRig | undefined;

/**
 * The `rig.close()` a test started itself. A second `rig.close()` returns at
 * once without waiting for the first, so teardown awaits this one instead.
 */
let closing: Promise<void> | undefined;

afterEach(async () => {
    const current = ctx;
    const started = closing;
    ctx = undefined;
    closing = undefined;
    if (current === undefined) return;
    // A call left pending inside a transaction holds that transaction open,
    // and PGlite 0.6's close() waits for it. On a red run close may not have
    // rejected it, or a queued transaction may have parked a new one, so
    // reject everything still in the probe's history, then bound the close.
    // drainAndReject walks the history whether or not close disposed the
    // probe; once close has settled every call it has nothing left to do,
    // and a call close left unsettled on purpose (outside a transaction) is
    // tracked by its test, so rejecting it here surfaces nothing.
    current.db.probe.drainAndReject(new Error('lifecycle.test.ts teardown rejected a call left pending'));
    await settleWithin(started ?? current.rig.close(), CLOSE_BOUND_MS, 'teardown rig.close()');
});

describe('Requirement: Maintenance path is unprobed', () => {
    it('Scenario: bootstrap and seed produce no calls', async () => {
        ctx = await createItemsRig();
        const { db } = ctx;

        await db.seed(items, [{ name: 'one' }, { name: 'two' }]);
        expect(db.probe.calls).toEqual([]);

        const rows = await db.adapter.select().from(items);
        expect(rows.map((r) => r.name).sort()).toEqual(['one', 'two']);
    });

    it('Scenario: seeding no rows is a no-op', async () => {
        ctx = await createItemsRig();
        const { db } = ctx;

        await expect(db.seed(items, [])).resolves.toBeUndefined();

        expect(db.probe.calls).toEqual([]);
        expect(await db.pglite.maintenance.execute('select count(*)::int as n from items')).toEqual({
            rows: [{ n: 0 }],
        });
    });
});

describe('Requirement: Lifecycle', () => {
    it('Scenario: reset empties tables and re-bootstraps', async () => {
        ctx = await createItemsRig();
        const { db, rig } = ctx;
        await db.seed(items, [{ name: 'gone' }]);

        await rig.reset();

        const tables = await db.pglite.maintenance.execute(
            `select tablename from pg_tables where schemaname = 'public' and tablename = 'items'`,
        );
        expect(tables.rows).toHaveLength(1);
        expect(await db.adapter.select().from(items)).toEqual([]);
    });

    it('Scenario: close releases PGlite', async () => {
        ctx = await createItemsRig();
        const { db } = ctx;

        await db.close();

        expect(db.pglite.pglite.closed).toBe(true);
    });

    it('Scenario: close completes while a call inside a transaction is pending', async () => {
        ctx = await createItemsRig();
        const { db, rig } = ctx;
        db.probe
            .sql(/from "items"/)
            .once()
            .park();
        // track() handles the rejection, so it cannot surface as unhandled.
        const transaction = track(db.adapter.transaction(async (tx) => tx.select().from(items)));
        await db.probe.sql(/from "items"/).expect.atLeast(1, { within });

        closing = rig.close();

        await expect(settleWithin(closing, CLOSE_BOUND_MS, 'rig.close()')).resolves.toBeUndefined();
        const err = await rejectionOf(
            settleWithin(transaction.promise, SETTLE_BOUND_MS, "the SUT's adapter.transaction(...)"),
        );
        const messages = selfAndCauseMessages(err);
        expect(
            messages,
            `the transaction's error or its cause is the close error; got ${JSON.stringify(messages)}`,
        ).toContain(CLOSED_WHILE_PENDING);
        expect(db.pglite.pglite.closed).toBe(true);
    });

    it('Scenario: close rejects an unsettled waiter', async () => {
        ctx = await createItemsRig();
        const { db, rig } = ctx;
        // intercept() registers a waiter, which core's dispose() rejects.
        // expect.atLeast(...) would not do: it registers a call notifier, which
        // dispose() drops without rejecting. observe() handles the rejection
        // before close.
        const waiter = observe(db.probe.sql('select 42').expect.intercept({ within: seconds(30) }));

        closing = rig.close();

        await expect(settleWithin(closing, CLOSE_BOUND_MS, 'rig.close()')).resolves.toBeUndefined();
        const outcome = await settleWithin(waiter.settled, SETTLE_BOUND_MS, 'the unsettled waiter');
        expect(describeOutcome(outcome)).toBe(`rejected with ${JSON.stringify([ONE_UNSETTLED_WAITER])}`);
    });

    it('Scenario: bootstrap failure disposes and rethrows', async () => {
        const rig = createRig();
        const boom = new Error('boom');
        let captured: { readonly closed: boolean } | undefined;
        try {
            const err = await rejectionOf(
                createProbedDrizzleAdapter({
                    harness: rig,
                    bootstrap: async (db) => {
                        captured = clientOf(db);
                        throw boom;
                    },
                }),
            );
            expect(err).toBe(boom);
            expect(captured, 'bootstrap must have been handed a PGlite client').toBeDefined();
            expect(captured?.closed, 'the PGlite instance bootstrap saw must be closed').toBe(true);
        } finally {
            await rig.close();
        }
    });
});

// The same requirement, split from the describe above for the per-function
// line budget: what close does to calls other than one held in a transaction.
describe('Requirement: Lifecycle (other calls in flight at close)', () => {
    it('Scenario: close leaves a pending call outside a transaction unsettled', async () => {
        ctx = await createItemsRig();
        const { db, rig } = ctx;
        db.probe.sql('select 1').once().park();
        // Drizzle's query promise runs its statement on every then(), so take
        // one real Promise of it. observe() handles a rejection, so it cannot
        // surface as unhandled.
        const execute = observe(Promise.resolve(db.adapter.execute(sql`select 1`)));
        await db.probe.sql('select 1').expect.atLeast(1, { within });

        closing = rig.close();

        await expect(settleWithin(closing, CLOSE_BOUND_MS, 'rig.close()')).resolves.toBeUndefined();
        await tick(UNSETTLED_WINDOW_MS);
        expect(
            describeOutcome(execute.outcome()),
            `the execute ${String(UNSETTLED_WINDOW_MS)} ms after rig.close() resolved`,
        ).toBe('unsettled');
    });

    it('Scenario: a transaction queued behind a held one does not keep close pending', async () => {
        ctx = await createItemsRig();
        const { db, rig } = ctx;
        db.probe
            .sql(/from "items"/)
            .always()
            .park();
        // track() handles each rejection, so neither can surface as unhandled.
        const first = track(db.adapter.transaction(async (tx) => tx.select().from(items)));
        const second = track(db.adapter.transaction(async (tx) => tx.select().from(items)));
        await db.probe.sql(/from "items"/).expect.atLeast(1, { within });
        // The second transaction waits for PGlite's transaction lock behind
        // the first, so only the first select is held when close begins.
        expect(db.probe.sql(/from "items"/).calls, 'selects recorded when close begins').toHaveLength(1);

        closing = rig.close();

        await expect(settleWithin(closing, CLOSE_BOUND_MS, 'rig.close()')).resolves.toBeUndefined();
        const firstMessages = selfAndCauseMessages(
            await rejectionOf(settleWithin(first.promise, SETTLE_BOUND_MS, 'the first adapter.transaction(...)')),
        );
        expect(
            firstMessages,
            `the first transaction's error or its cause is the close error; got ${JSON.stringify(firstMessages)}`,
        ).toContain(CLOSED_WHILE_PENDING);
        const secondMessages = selfAndCauseMessages(
            await rejectionOf(settleWithin(second.promise, SETTLE_BOUND_MS, 'the second adapter.transaction(...)')),
        );
        expect(
            secondMessages,
            `the second transaction's error or its cause is core's closed-probe error; got ${JSON.stringify(secondMessages)}`,
        ).toContain(HARNESS_CLOSED);
    });

    it('Scenario: a statement PGlite is running at close settles with its result', async () => {
        ctx = await createItemsRig();
        const { db, rig } = ctx;
        // Hold PGlite's query lock so the statement the default rule forwards
        // is still inside PGlite, started and unfinished, when close begins,
        // however fast PGlite runs it. Released in finally, so a failed
        // assertion cannot leave close (or teardown) waiting on it.
        const lock = await holdQueryLock(db.pglite.pglite);
        try {
            const execute = observe(Promise.resolve(db.adapter.execute(sql`select 1 as one`)));
            await db.probe.sql('select 1 as one').expect.atLeast(1, { within });
            expect(describeOutcome(execute.outcome()), 'the forwarded execute when close begins').toBe('unsettled');

            closing = rig.close();
            // Let close run up to PGlite's close() while the statement is still held.
            await tick();
            lock.release();

            await expect(settleWithin(closing, CLOSE_BOUND_MS, 'rig.close()')).resolves.toBeUndefined();
            const outcome = await settleWithin(execute.settled, SETTLE_BOUND_MS, "the SUT's execute");
            expect(outcome, `the execute settles with its own result; it ${describeOutcome(outcome)}`).toMatchObject({
                status: 'resolved',
                value: { rows: [{ one: 1 }] },
            });
        } finally {
            lock.release();
            await lock.released;
        }
    });

    it('Scenario: a statement PGlite is running inside a transaction at close settles with its result', async () => {
        ctx = await createItemsRig();
        const { db, rig } = ctx;
        // Unlike the top-level test, this one does not hold PGlite's query lock
        // (the transaction's BEGIN takes it too, so holding it would need a gate
        // in the callback). It relies on PGlite not having finished the select
        // when close begins. If it has, the test passes
        // without exercising close, so it can be vacuous on a correct
        // implementation but never falsely red. observe() handles a rejection.
        const transaction = observe(db.adapter.transaction(async (tx) => tx.execute(sql`select 1 as one`)));
        await db.probe.sql('select 1 as one').expect.atLeast(1, { within });

        closing = rig.close();

        await expect(settleWithin(closing, CLOSE_BOUND_MS, 'rig.close()')).resolves.toBeUndefined();
        const outcome = await settleWithin(transaction.settled, SETTLE_BOUND_MS, "the SUT's adapter.transaction(...)");
        expect(
            outcome,
            `the transaction settles with the statement's result; it ${describeOutcome(outcome)}`,
        ).toMatchObject({ status: 'resolved', value: { rows: [{ one: 1 }] } });
    });
});

describe('Requirement: Notifications on the same instance', () => {
    it('Scenario: NOTIFY through the adapter reaches a listener', async () => {
        ctx = await createItemsRig();
        const { db } = ctx;
        const received: string[] = [];
        const unlisten = await db.notifications.listen('work_ready', (payload) => received.push(payload));
        try {
            await db.adapter.execute(sql`select pg_notify('work_ready', 'x')`);
            await waitFor(() => received.length > 0);
            expect(received).toEqual(['x']);
        } finally {
            await unlisten();
        }
    });
});

/**
 * `bootstrap` is typed `PgliteDatabase<TSchema>`, which does not declare the
 * `$client` drizzle() attaches at runtime; read it with a runtime check.
 */
function clientOf(db: object): { readonly closed: boolean } {
    const client: unknown = Reflect.get(db, '$client');
    if (typeof client !== 'object' || client === null || typeof Reflect.get(client, 'closed') !== 'boolean') {
        throw new Error('bootstrap db has no PGlite $client');
    }
    return {
        get closed(): boolean {
            return Reflect.get(client, 'closed') === true;
        },
    };
}

/**
 * The messages of `err` and of its direct `cause`, for the scenarios' "is, or
 * has as its `cause`": drizzle-orm >= 0.44 wraps a driver error in
 * `DrizzleQueryError` with the original as `cause`.
 */
function selfAndCauseMessages(err: unknown): string[] {
    const candidates: unknown[] = err instanceof Error ? [err, err.cause] : [err];
    return candidates.filter((e): e is Error => e instanceof Error).map((e) => e.message);
}

type Outcome<T> =
    | { readonly status: 'unsettled' }
    | { readonly status: 'resolved'; readonly value: T }
    | { readonly status: 'rejected'; readonly reason: unknown };

interface Observed<T> {
    /** The outcome so far: `unsettled` until the promise settles. */
    outcome(): Outcome<T>;
    /** Resolves with the outcome once the promise settles; never rejects. */
    readonly settled: Promise<Outcome<T>>;
}

/** Record how `promise` settles. Handles its rejection, so it cannot surface as unhandled. */
function observe<T>(promise: Promise<T>): Observed<T> {
    let current: Outcome<T> = { status: 'unsettled' };
    const settled = promise.then(
        (value): Outcome<T> => {
            current = { status: 'resolved', value };
            return current;
        },
        (reason: unknown): Outcome<T> => {
            current = { status: 'rejected', reason };
            return current;
        },
    );
    return { outcome: () => current, settled };
}

/** `unsettled`, or how the promise settled, with a rejection's message chain. */
function describeOutcome(outcome: Outcome<unknown>): string {
    switch (outcome.status) {
        case 'unsettled':
            return 'unsettled';
        case 'resolved':
            return `resolved with ${JSON.stringify(outcome.value)}`;
        case 'rejected':
            return `rejected with ${JSON.stringify(chainMessages(outcome.reason))}`;
    }
}

interface QueryLock {
    /** Let PGlite run queries again. Idempotent. */
    release(): void;
    /** Resolves once PGlite has given the lock back; never rejects. */
    readonly released: Promise<void>;
}

/**
 * Take PGlite's query lock (`runExclusive`) and keep it until `release()`.
 * `pglite.query` takes the transaction lock and then this one, so a statement
 * PGlite accepts meanwhile waits inside PGlite, and so does `pglite.close()`.
 */
async function holdQueryLock(pglite: Pick<PGlite, 'runExclusive'>): Promise<QueryLock> {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let acquired: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
        acquired = resolve;
    });
    const released = pglite
        .runExclusive(async () => {
            acquired();
            await gate;
        })
        .then(
            () => undefined,
            () => undefined,
        );
    await held;
    return { release: () => release(), released };
}

/** `promise`, or a rejection naming `what` if `ms` pass first. */
async function settleWithin<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not settle within ${String(ms)} ms`)), ms);
    });
    try {
        return await Promise.race([promise, bound]);
    } finally {
        clearTimeout(timer);
    }
}

/** Poll on real timers; PGlite delivers notifications asynchronously. */
async function waitFor(condition: () => boolean, attempts = 40): Promise<void> {
    for (let i = 0; i < attempts && !condition(); i += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
}

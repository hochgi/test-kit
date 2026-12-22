/**
 * Delta P14 → "Requirement: Maintenance path is unprobed",
 * "Requirement: Lifecycle" and "Requirement: Notifications on the same
 * instance". Delta P15 → MODIFIED "Requirement: Lifecycle (pg-drizzle.md)":
 * the two close-with-pending-calls scenarios.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createRig, milliseconds } from '@hochgi/test-kit';
import { createProbedDrizzleAdapter } from '@hochgi/test-kit-pg-drizzle';
import { createItemsRig, items, rejectionOf, track, type ItemsRig } from './fixtures.js';

const within = milliseconds(2_000);

/** The scenarios' bound on `rig.close()`: past it the test fails instead of hanging to the test timeout. */
const CLOSE_BOUND_MS = 5_000;

/** How long a pending SUT call may take to reject once `rig.close()` has resolved. */
const SETTLE_BOUND_MS = 2_000;

const CLOSED_WHILE_PENDING = 'pg-drizzle: closed while this call was pending';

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
    // and PGlite 0.6's close() waits for it. Reject anything still pending
    // so no PGlite outlives its test, then bound the close.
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

    it('Scenario: close rejects a pending call outside a transaction', async () => {
        ctx = await createItemsRig();
        const { db, rig } = ctx;
        db.probe.sql('select 1').once().park();
        // Drizzle's query promise runs its statement on every then(), so take
        // one real Promise of it. track() handles the rejection, so it cannot
        // surface as unhandled.
        const execute = track(Promise.resolve(db.adapter.execute(sql`select 1`)));
        await db.probe.sql('select 1').expect.atLeast(1, { within });

        closing = rig.close();

        await expect(settleWithin(closing, CLOSE_BOUND_MS, 'rig.close()')).resolves.toBeUndefined();
        const err = await rejectionOf(settleWithin(execute.promise, SETTLE_BOUND_MS, "the SUT's execute"));
        const messages = selfAndCauseMessages(err);
        expect(
            messages,
            `the execute's error or its cause is the close error; got ${JSON.stringify(messages)}`,
        ).toContain(CLOSED_WHILE_PENDING);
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

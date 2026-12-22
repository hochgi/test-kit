/**
 * Delta P15 → "Requirement: pg-sequelize runs Sequelize on pg over PGlite's
 * node-postgres connection". Asserts on what the probed `adapter` returns and
 * on `probe.calls`.
 *
 * Every `it` builds its own rig and closes it in `afterEach`. The bootstrap
 * runs on the maintenance Sequelize, so its DDL and fixture rows are not
 * calls.
 *
 * Tests marked "Characterisation" were already green on pglite 0.3.16 with
 * `@middle-management/pglite-pg-adapter`, on purpose. The requirement says the
 * adapter swap SHALL NOT change them, so they guard the swap rather than drive
 * it. Tests marked "Characterisation of the phase-3 adapter" were added after
 * the phase-4 review and were green when written: they pin a README claim the
 * swap already made true.
 *
 * The overlap scenarios race every settle against `SETTLE_BOUND_MS`, so a
 * regression fails with a message naming the statement that hung, instead of
 * running into the 60 s test timeout.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { QueryTypes, type Sequelize } from 'sequelize';
import { createRig, seconds, type Rig } from '@hochgi/test-kit';
import { createProbedSequelizeAdapter, type ProbedSequelizeAdapter } from '@hochgi/test-kit-pg-sequelize';

/** The `pg_type` oid of `int8` (`BIGINT`). */
const INT8_OID = 20;

const INSERT_ONE = 'insert into ledger (id) values (1)';
const INSERT_TWO = 'insert into ledger (id) values (2)';

const SELECT_ONE = 'select 1::int as one';

/** How long each overlapping statement gets to settle (the delta's "within 5 s"). */
const SETTLE_BOUND_MS = 5000;

/**
 * How long `rig.close()` gets. A statement stuck on PGlite, or a call left
 * parked, also hangs `close()`, which would otherwise run into the 60 s hook
 * timeout. Past the bound the hook fails and the stuck instance is abandoned.
 * Every test has its own PGlite, so the next test does not share it.
 */
const CLOSE_BOUND_MS = 10_000;

/** One statement per query: the multi-statement case is a scenario of its own. */
async function bootstrap(sequelize: Sequelize): Promise<void> {
    await sequelize.query('create table numbers (n bigint not null)');
    await sequelize.query('insert into numbers (n) values (2)');
    await sequelize.query('create table stamped (at timestamptz not null default now(), tags text[] not null)');
    await sequelize.query(`insert into stamped (tags) values (ARRAY['a','b'])`);
    await sequelize.query('create table ledger (id int primary key)');
    await sequelize.query(
        'create table typed (amount numeric(10,2) not null, code text not null, born date not null, ' +
            'span interval not null, bounds int4range not null, raw bytea not null)',
    );
    // `'\\x0102'` is the SQL literal `'\x0102'`: bytea hex input for bytes 1 and 2.
    await sequelize.query(
        `insert into typed (amount, code, born, span, bounds, raw) ` +
            `values (12.5, '00123', '2024-01-02', '1 day', '[1,5)', '\\x0102')`,
    );
}

let rig: Rig | undefined;

afterEach(async () => {
    const closing = rig?.close();
    rig = undefined;
    if (closing) await settlesWithin('rig.close()', closing, CLOSE_BOUND_MS);
});

async function attach(boot: (sequelize: Sequelize) => Promise<void> = bootstrap): Promise<ProbedSequelizeAdapter> {
    const created = createRig();
    rig = created;
    return created.attach(createProbedSequelizeAdapter({ harness: created, bootstrap: boot }));
}

function sqls(db: ProbedSequelizeAdapter): string[] {
    return db.probe.calls.map((call) => call.sql);
}

/** The statements Sequelize sends when it first connects: the `pg_type` range lookup and the version query. */
function isConnectTime(sql: string): boolean {
    return sql.startsWith('WITH ranges AS') || sql === 'SHOW SERVER_VERSION';
}

function selectN(db: ProbedSequelizeAdapter): Promise<Array<{ n: unknown }>> {
    return db.adapter.query<{ n: unknown }>('select n from numbers', { type: QueryTypes.SELECT });
}

function ledgerIds(db: ProbedSequelizeAdapter): Promise<Array<{ id: number }>> {
    return db.adapter.query<{ id: number }>('select id from ledger order by id', { type: QueryTypes.SELECT });
}

/**
 * `promise`, or a rejection naming `label` once `boundMs` passes without it
 * settling. `Promise.race` subscribes to `promise`, so a late rejection is
 * still handled.
 */
async function settlesWithin<T>(label: string, promise: Promise<T>, boundMs = SETTLE_BOUND_MS): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            reject(new Error(`${label} did not settle within ${String(boundMs)} ms`));
        }, boundMs);
    });
    try {
        return await Promise.race([promise, bound]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * An adapter whose probed Sequelize already holds a connected client, so the
 * statements a test starts next reach PGlite together instead of one waiting
 * on a connect. Without it the first probed statement spends its time on the
 * connect-time calls and does not overlap anything. The maintenance client is
 * still connected from `bootstrap` (the pool's `idle` is 1000 ms).
 */
async function attachConnected(): Promise<ProbedSequelizeAdapter> {
    const db = await attach();
    await db.adapter.query('select 1');
    return db;
}

/** Whether `promise` is still unsettled once the current macrotask queue has run. */
async function isStillPending(promise: Promise<unknown>): Promise<boolean> {
    const settled = promise.then(
        () => false,
        () => false,
    );
    return Promise.race([settled, sleep(0).then(() => true)]);
}

describe("Requirement: pg-sequelize runs Sequelize on pg over PGlite's node-postgres connection (result parsing)", () => {
    it('Scenario: BIGINT is a string and INTEGER a number', async () => {
        const db = await attach();

        const rows = await db.adapter.query('select n, 2::int as i from numbers', { type: QueryTypes.SELECT });

        expect(rows).toEqual([{ n: '2', i: 2 }]);
    });

    // Characterisation: green before P15.
    it('Scenario: TIMESTAMPTZ is a Date and TEXT[] an array', async () => {
        const db = await attach();

        const rows = await db.adapter.query<{ at: unknown; tags: unknown }>('select at, tags from stamped', {
            type: QueryTypes.SELECT,
        });

        expect(rows).toHaveLength(1);
        expect(rows[0]?.at).toBeInstanceOf(Date);
        expect(rows[0]?.tags).toEqual(['a', 'b']);
    });

    it('Scenario: a parser registered on pg.types applies', async () => {
        const db = await attach();
        const defaultInt8 = pg.types.getTypeParser(INT8_OID);

        pg.types.setTypeParser(INT8_OID, (value: string) => Number(value));
        try {
            expect(await selectN(db), 'with the registered int8 parser').toEqual([{ n: 2 }]);
        } finally {
            pg.types.setTypeParser(INT8_OID, defaultInt8);
        }

        expect(await selectN(db), 'with the default int8 parser restored').toEqual([{ n: '2' }]);
    });

    // Scenario added to the delta after phase 2: the maintenance
    // Sequelize also connects through pg, so a bootstrap read parses the same way.
    it('Scenario: the maintenance Sequelize parses BIGINT as a string too', async () => {
        const seen: unknown[] = [];

        await attach(async (sequelize) => {
            await bootstrap(sequelize);
            const rows = await sequelize.query<{ n: unknown }>('select n from numbers', { type: QueryTypes.SELECT });
            seen.push(...rows.map((row) => row.n));
        });

        expect(seen).toEqual(['2']);
    });

    // Characterisation of the phase-3 adapter: pins the README's list of the
    // other result-type changes from 2.x.
    it('Scenario: other result types parse as pg parses them', async () => {
        const db = await attach();

        const rows = await db.adapter.query<Record<string, unknown>>(
            'select amount, code, born, span, bounds, raw from typed',
            { type: QueryTypes.SELECT },
        );

        expect(rows).toHaveLength(1);
        const row = rows[0] ?? {};
        expect(row['amount'], 'numeric(10,2) 12.5').toBe('12.50');
        expect(row['code'], "text '00123'").toBe('00123');
        expect(row['born'], "date '2024-01-02'").toBe('2024-01-02');
        expect(row['span'], "interval '1 day'").toMatchObject({ days: 1 });
        expect(row['bounds'], "int4range '[1,5)'").toEqual([
            { value: 1, inclusive: true },
            { value: 5, inclusive: false },
        ]);
        expect(row['raw'], "bytea '\\x0102'").toBeInstanceOf(Buffer);
        expect(row['raw'], "bytea '\\x0102'").toEqual(Buffer.from([1, 2]));
    });
});

describe("Requirement: pg-sequelize runs Sequelize on pg over PGlite's node-postgres connection (probe calls)", () => {
    // Characterisation: green before P15.
    it('Scenario: a managed transaction commits, and its control statements are calls', async () => {
        const db = await attach();

        await db.adapter.transaction(async (t) => {
            await db.adapter.query(INSERT_ONE, { transaction: t });
            await db.adapter.query(INSERT_TWO, { transaction: t });
        });
        const calls = sqls(db).filter((sql) => !isConnectTime(sql));

        expect(await ledgerIds(db), 'both rows are visible afterwards').toEqual([{ id: 1 }, { id: 2 }]);
        expect(calls).toEqual(['START TRANSACTION;', INSERT_ONE, INSERT_TWO, 'COMMIT;']);
    });

    // Characterisation: green before P15.
    it('Scenario: a managed transaction that throws rolls back', async () => {
        const db = await attach();

        await expect(
            db.adapter.transaction(async (t) => {
                await db.adapter.query(INSERT_ONE, { transaction: t });
                throw new Error('boom');
            }),
        ).rejects.toThrow('boom');
        const calls = sqls(db);

        expect(await ledgerIds(db), 'the row is not visible afterwards').toEqual([]);
        expect(calls).toContain('ROLLBACK;');
    });

    // Characterisation: green before P15.
    it('Scenario: connect-time calls are unchanged', async () => {
        const db = await attach();

        await db.adapter.query('select 1');
        const calls = sqls(db);

        expect(calls).toHaveLength(3);
        expect(calls[0]).toMatch(/^WITH ranges AS/);
        expect(calls[1]).toBe('SHOW SERVER_VERSION');
        expect(calls[2]).toBe('select 1');
    });
});

describe("Requirement: pg-sequelize runs Sequelize on pg over PGlite's node-postgres connection (connections)", () => {
    // Characterisation: green before P15. The pool's `idle` is 1000 ms, but it
    // evicts on a 1000 ms timer compared against wall-clock time, so a reap is
    // only certain after 2000 ms.
    it('Scenario: a query after the pool reaps an idle client succeeds', async () => {
        const db = await attach();
        await db.adapter.query('select 1');

        await sleep(2500);

        expect(await db.adapter.query('select 1::int as one', { type: QueryTypes.SELECT })).toEqual([{ one: 1 }]);
    });

    it('Scenario: a raw multi-statement query without replacements succeeds', async () => {
        const db = await attach();

        await expect(db.adapter.query('select 1; select 2')).resolves.toBeDefined();
    });

    // Characterisation of the phase-3 adapter: Sequelize inlines replacements,
    // so the statement still reaches pg without parameters.
    it('Scenario: a raw multi-statement query with replacements succeeds', async () => {
        const db = await attach();

        await expect(
            db.adapter.query('select :a::int as a; select 2', { replacements: { a: 1 } }),
        ).resolves.toBeDefined();
    });

    // Characterisation of the phase-3 adapter: with bind, pg sends a prepared
    // statement, which a real server rejects too.
    it('Scenario: a raw multi-statement query with bind rejects', async () => {
        const db = await attach();

        await expect(db.adapter.query('select $1::int as a; select 2', { bind: [1] })).rejects.toThrow(
            'cannot insert multiple commands into a prepared statement',
        );
    });
});

describe("Requirement: pg-sequelize runs Sequelize on pg over PGlite's node-postgres connection (overlapping statements)", () => {
    it('Scenario: a probed query and a seed that overlap both settle', async () => {
        const db = await attachConnected();

        const select = db.adapter.query<{ n: number }>('select count(*)::int as n from ledger', {
            type: QueryTypes.SELECT,
        });
        const seeded = db.seed('ledger', [{ id: 1 }]);
        const [rows] = await Promise.all([
            settlesWithin('the probed select', select),
            settlesWithin("seed('ledger', [{ id: 1 }])", seeded),
        ]);

        expect(rows).toHaveLength(1);
        expect([0, 1], 'the count sees the seeded row or not, nothing else').toContain(rows[0]?.n);
        expect(await settlesWithin('reading ledger back', ledgerIds(db))).toEqual([{ id: 1 }]);
    });

    it('Scenario: overlapping parameterised queries keep their own results', async () => {
        const db = await attachConnected();

        for (let k = 1; k <= 20; k++) {
            const select = db.adapter.query<{ x: number }>('select $1::int as x', {
                bind: [k],
                type: QueryTypes.SELECT,
            });
            const seeded = db.seed('ledger', [{ id: k }]);
            const [rows] = await Promise.all([
                settlesWithin(`round ${String(k)}: the probed select`, select),
                settlesWithin(`round ${String(k)}: seed`, seeded),
            ]);

            expect(rows, `round ${String(k)}`).toEqual([{ x: k }]);
        }
        const ids = Array.from({ length: 20 }, (_, i) => ({ id: i + 1 }));
        expect(await settlesWithin('reading ledger back', ledgerIds(db))).toEqual(ids);
    });

    it('Scenario: a probed query and reset() that overlap both settle', async () => {
        const db = await attachConnected();

        const select = db.adapter.query<{ x: number }>('select $1::int as x', { bind: [1], type: QueryTypes.SELECT });
        // `ProbedAdapterWithLifecycle` types `reset()` as `Promise<void> | void`.
        const reset = Promise.resolve(db.reset());
        const [rows] = await Promise.all([settlesWithin('the probed select', select), settlesWithin('reset()', reset)]);

        expect(rows).toEqual([{ x: 1 }]);
    });

    // Characterisation of the phase-3 adapter: green before the overlap fix
    // too. It guards the fix against holding the lock across a parked call.
    it('Scenario: a pending call does not block seed', async () => {
        const db = await attachConnected();
        const held = db.probe.sql(SELECT_ONE);
        held.always().park();
        const reached = held.expect.observe({ within: seconds(5) });

        const select = db.adapter.query<{ one: number }>(SELECT_ONE, { type: QueryTypes.SELECT });
        await reached;
        await settlesWithin("seed('ledger', [{ id: 1 }]) beside a pending call", db.seed('ledger', [{ id: 1 }]));

        expect(await isStillPending(select), 'the select is still pending once seed resolves').toBe(true);
        // The root probe's `drainAndForward`: a `probe.sql(...)` selection is
        // typed with one but does not carry it at runtime. Nothing else is
        // unsettled here, so this forwards exactly the held select.
        db.probe.drainAndForward();
        expect(await settlesWithin('the forwarded select', select)).toEqual([{ one: 1 }]);
    });
});

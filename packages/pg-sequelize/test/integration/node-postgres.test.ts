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
 * it.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { QueryTypes, type Sequelize } from 'sequelize';
import { createRig, type Rig } from '@hochgi/test-kit';
import { createProbedSequelizeAdapter, type ProbedSequelizeAdapter } from '@hochgi/test-kit-pg-sequelize';

/** The `pg_type` oid of `int8` (`BIGINT`). */
const INT8_OID = 20;

const INSERT_ONE = 'insert into ledger (id) values (1)';
const INSERT_TWO = 'insert into ledger (id) values (2)';

/** One statement per query: the multi-statement case is a scenario of its own. */
async function bootstrap(sequelize: Sequelize): Promise<void> {
    await sequelize.query('create table numbers (n bigint not null)');
    await sequelize.query('insert into numbers (n) values (2)');
    await sequelize.query('create table stamped (at timestamptz not null default now(), tags text[] not null)');
    await sequelize.query(`insert into stamped (tags) values (ARRAY['a','b'])`);
    await sequelize.query('create table ledger (id int primary key)');
}

let rig: Rig | undefined;

afterEach(async () => {
    await rig?.close();
    rig = undefined;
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
});

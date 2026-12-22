/**
 * Delta GH-30 → "Requirement: pg-* adapters forward loadDataDir" (pg-kysely).
 *
 * The snapshot is built once per file; every adapter gets its own rig, closed
 * in `afterEach`.
 */
import { afterEach, assert, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { sql, type Kysely } from 'kysely';
import { createRig, type Rig } from '@hochgi/test-kit';
import {
    createProbedKyselyAdapter,
    type CreateProbedKyselyAdapterOptions,
    type ProbedKyselyAdapter,
} from '@hochgi/test-kit-pg-kysely';

interface Db {
    widgets: { id: number; name: string };
}

type Snapshot = Blob | File;

const SNAPSHOT_ROW = { id: 1, name: 'sprocket' } as const;
const SEEDED_ROW = { id: 2, name: 'cog' } as const;
const CREATE_WIDGETS = 'create table if not exists widgets (id int primary key, name text not null)';

let rig: Rig | undefined;

afterEach(async () => {
    await rig?.close();
    rig = undefined;
});

async function attach(
    options: Omit<CreateProbedKyselyAdapterOptions<Db>, 'harness'>,
): Promise<{ readonly rig: Rig; readonly db: ProbedKyselyAdapter<Db> }> {
    const created = createRig();
    rig = created;
    const db = await created.attach(createProbedKyselyAdapter<Db>({ harness: created, ...options }));
    return { rig: created, db };
}

/** An idempotent bootstrap that records, per run, how many widgets it could already see. */
function countingBootstrap(): {
    readonly bootstrap: (db: Kysely<Db>) => Promise<void>;
    readonly widgetsSeen: number[];
} {
    const widgetsSeen: number[] = [];
    return {
        widgetsSeen,
        async bootstrap(db) {
            await sql.raw(CREATE_WIDGETS).execute(db);
            const result = await sql<{ n: number }>`select count(*)::int as n from widgets`.execute(db);
            widgetsSeen.push(Number(result.rows[0]?.n));
        },
    };
}

function selectWidgets(db: ProbedKyselyAdapter<Db>): Promise<Array<{ id: number; name: string }>> {
    return db.adapter.selectFrom('widgets').selectAll().orderBy('id').execute();
}

describe('Requirement: pg-* adapters forward loadDataDir (pg-kysely)', () => {
    let snapshot: Snapshot;

    beforeAll(async () => {
        const source = new PGlite();
        try {
            await source.exec('create table widgets (id int primary key, name text not null)');
            await source.query('insert into widgets (id, name) values ($1, $2)', [SNAPSHOT_ROW.id, SNAPSHOT_ROW.name]);
            snapshot = await source.dumpDataDir('none');
        } finally {
            await source.close();
        }
    });

    it("Scenario: the adapter sees the snapshot's data", async () => {
        const { db } = await attach({ loadDataDir: snapshot, bootstrap: countingBootstrap().bootstrap });

        expect(await selectWidgets(db)).toEqual([SNAPSHOT_ROW]);
        expect(await db.pglite.maintenance.execute('select * from widgets')).toEqual({ rows: [SNAPSHOT_ROW] });
    });

    it('Scenario: bootstrap runs once after the load', async () => {
        const counting = countingBootstrap();

        await attach({ loadDataDir: snapshot, bootstrap: counting.bootstrap });

        expect(counting.widgetsSeen, 'one bootstrap run, which already saw the snapshot row').toEqual([1]);
    });

    it('Scenario: reset on a loaded adapter drops user tables and re-bootstraps', async () => {
        const counting = countingBootstrap();
        const { db, rig: loaded } = await attach({ loadDataDir: snapshot, bootstrap: counting.bootstrap });
        // Precondition: this adapter really started from the snapshot.
        expect(await selectWidgets(db)).toEqual([SNAPSHOT_ROW]);

        await loaded.reset();

        expect(counting.widgetsSeen).toHaveLength(2);
        const tables = await db.pglite.maintenance.execute(
            `select tablename from pg_tables where schemaname = 'public' and tablename = 'widgets'`,
        );
        expect(tables.rows).toHaveLength(1);
        expect(await selectWidgets(db)).toEqual([]);
    });

    it('Scenario: probing is unaffected by the load', async () => {
        const { db } = await attach({ loadDataDir: snapshot, bootstrap: countingBootstrap().bootstrap });
        await db.seed('widgets', [SEEDED_ROW]);

        const rows = await selectWidgets(db);

        expect(db.probe.calls).toHaveLength(1);
        expect(db.probe.calls[0]?.sql).toMatch(/^select\b.*"widgets"/i);
        expect(rows, 'the select runs against the loaded database').toEqual([SNAPSHOT_ROW, SEEDED_ROW]);
    });
});

/** What `promise` rejects with, or `undefined` if it resolved (a resolved adapter is closed with its rig). */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (err) {
        return err;
    }
    return undefined;
}

describe('Requirement: A data directory PGlite cannot start from fails with a version hint (pg-kysely)', () => {
    it('Scenario: each pg-* factory surfaces the hint without bootstrapping', async () => {
        let bootstraps = 0;

        const error = await rejectionOf(
            attach({
                loadDataDir: new Blob([]),
                bootstrap: async () => {
                    bootstraps += 1;
                },
            }),
        );

        assert.instanceOf(error, Error, 'createProbedKyselyAdapter({ loadDataDir: new Blob([]) }) must reject');
        expect(error.message).toContain('same PGlite version');
        expect(bootstraps, 'bootstrap invocations').toBe(0);
    });
});

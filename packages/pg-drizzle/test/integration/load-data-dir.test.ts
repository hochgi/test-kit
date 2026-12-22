/**
 * Delta GH-30 → "Requirement: pg-* adapters forward loadDataDir" (pg-drizzle)
 * and "Requirement: The Drizzle migration journal and reset are documented"
 * (scenario: the recipe survives reset end-to-end).
 *
 * Snapshots are built once per describe; every adapter gets its own rig,
 * closed in `afterEach`.
 */
import { fileURLToPath } from 'node:url';
import { afterEach, assert, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { integer, pgTable, serial, text } from 'drizzle-orm/pg-core';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createRig, type Rig } from '@hochgi/test-kit';
import {
    createProbedDrizzleAdapter,
    type CreateProbedDrizzleAdapterOptions,
    type ProbedDrizzleAdapter,
} from '@hochgi/test-kit-pg-drizzle';

type Snapshot = Blob | File;

const widgets = pgTable('widgets', {
    id: integer('id').primaryKey(),
    name: text('name').notNull(),
});
const gadgets = pgTable('gadgets', {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
});

const SNAPSHOT_ROW = { id: 1, name: 'sprocket' } as const;
const SEEDED_ROW = { id: 2, name: 'cog' } as const;
const CREATE_WIDGETS = 'create table if not exists widgets (id int primary key, name text not null)';

const migrationsFolder = fileURLToPath(new URL('../fixtures/snapshot-migrations', import.meta.url));
const MIGRATION_CONFIG = { migrationsFolder, migrationsSchema: 'public' } as const;

let rig: Rig | undefined;

afterEach(async () => {
    await rig?.close();
    rig = undefined;
});

async function attach(
    options: Omit<CreateProbedDrizzleAdapterOptions, 'harness'>,
): Promise<{ readonly rig: Rig; readonly db: ProbedDrizzleAdapter }> {
    const created = createRig();
    rig = created;
    const db = await created.attach(createProbedDrizzleAdapter({ harness: created, ...options }));
    return { rig: created, db };
}

/** An idempotent bootstrap that records, per run, how many widgets it could already see. */
function countingBootstrap(): {
    readonly bootstrap: (db: PgliteDatabase) => Promise<void>;
    readonly widgetsSeen: number[];
} {
    const widgetsSeen: number[] = [];
    return {
        widgetsSeen,
        async bootstrap(db) {
            await db.execute(sql.raw(CREATE_WIDGETS));
            const result = await db.execute<{ n: number }>(sql`select count(*)::int as n from widgets`);
            widgetsSeen.push(Number(result.rows[0]?.n));
        },
    };
}

async function publicTables(db: ProbedDrizzleAdapter, name: string): Promise<number> {
    const result = await db.pglite.maintenance.execute(
        `select tablename from pg_tables where schemaname = 'public' and tablename = $1`,
        [name],
    );
    return result.rows.length;
}

describe('Requirement: pg-* adapters forward loadDataDir (pg-drizzle)', () => {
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

        expect(await db.adapter.select().from(widgets)).toEqual([SNAPSHOT_ROW]);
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
        expect(await db.adapter.select().from(widgets)).toEqual([SNAPSHOT_ROW]);

        await loaded.reset();

        expect(counting.widgetsSeen).toHaveLength(2);
        expect(await publicTables(db, 'widgets')).toBe(1);
        expect(await db.adapter.select().from(widgets)).toEqual([]);
    });

    it('Scenario: probing is unaffected by the load', async () => {
        const { db } = await attach({ loadDataDir: snapshot, bootstrap: countingBootstrap().bootstrap });
        await db.seed(widgets, [SEEDED_ROW]);

        const rows = await db.adapter.select().from(widgets).orderBy(widgets.id);

        expect(db.probe.calls).toHaveLength(1);
        expect(db.probe.calls[0]?.sql).toMatch(/^select\b.*"widgets"/i);
        expect(rows, 'the select runs against the loaded database').toEqual([SNAPSHOT_ROW, SEEDED_ROW]);
    });
});

describe('Requirement: The Drizzle migration journal and reset are documented', () => {
    let snapshot: Snapshot;

    beforeAll(async () => {
        const source = new PGlite();
        try {
            await migrate(drizzle(source), MIGRATION_CONFIG);
            // Marker row: proves the adapter booted from this snapshot, not from an empty database.
            await source.query(`insert into gadgets (name) values ('from-snapshot')`);
            snapshot = await source.dumpDataDir('none');
        } finally {
            await source.close();
        }
    });

    it('Scenario: the recipe survives reset end-to-end', async () => {
        const { db, rig: loaded } = await attach({
            loadDataDir: snapshot,
            bootstrap: (maintenance) => migrate(maintenance, MIGRATION_CONFIG),
        });

        expect(await publicTables(db, 'gadgets'), 'migrated table after construction').toBe(1);
        expect((await db.adapter.select().from(gadgets)).map((g) => g.name)).toEqual(['from-snapshot']);
        await db.seed(gadgets, [{ name: 'seeded' }]);

        await loaded.reset();

        expect(await publicTables(db, 'gadgets'), 'migrated table after reset').toBe(1);
        expect(await db.adapter.select().from(gadgets)).toEqual([]);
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

describe('Requirement: A data directory PGlite cannot start from fails with a version hint (pg-drizzle)', () => {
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

        assert.instanceOf(error, Error, 'createProbedDrizzleAdapter({ loadDataDir: new Blob([]) }) must reject');
        expect(error.message).toContain('same PGlite version');
        expect(bootstraps, 'bootstrap invocations').toBe(0);
    });
});

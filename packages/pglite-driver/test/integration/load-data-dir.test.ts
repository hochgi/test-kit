/**
 * Delta GH-30 → "Requirement: pglite-driver accepts a data directory to start
 * from". Asserts at the handle `createPgliteHandle` returns.
 *
 * Snapshots are built once per describe (PGlite boot is the slow part); every
 * handle a test creates is closed in `afterEach`.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PGlite, type PGliteOptions } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { createPgliteHandle, type CreatePgliteHandleOptions, type PgliteHandle } from '@hochgi/test-kit-pglite-driver';

type Snapshot = NonNullable<PGliteOptions['loadDataDir']>;

const WIDGET = { id: 1, name: 'sprocket' } as const;

const open: PgliteHandle[] = [];

async function handleFor(options?: CreatePgliteHandleOptions): Promise<PgliteHandle> {
    const handle = await createPgliteHandle(options);
    open.push(handle);
    return handle;
}

afterEach(async () => {
    await Promise.all(open.splice(0).map((handle) => handle.close()));
});

/** Boot a PGlite, create `widgets` with one row, and dump it uncompressed. */
async function widgetsSnapshot(options?: PGliteOptions, setup: ReadonlyArray<string> = []): Promise<Snapshot> {
    const source = new PGlite(options);
    try {
        for (const statement of setup) {
            await source.exec(statement);
        }
        await source.exec('create table widgets (id int primary key, name text not null)');
        await source.query('insert into widgets (id, name) values ($1, $2)', [WIDGET.id, WIDGET.name]);
        return await source.dumpDataDir('none');
    } finally {
        await source.close();
    }
}

async function widgetCount(handle: PgliteHandle): Promise<number> {
    const result = await handle.maintenance.execute('select count(*)::int as n from widgets');
    return Number(result.rows[0]?.['n']);
}

const PUBLIC_TABLES = `select tablename from pg_tables where schemaname = 'public'`;

describe('Requirement: pglite-driver accepts a data directory to start from', () => {
    let snapshot: Snapshot;

    beforeAll(async () => {
        snapshot = await widgetsSnapshot();
    });

    it('Scenario: without loadDataDir the database starts empty', async () => {
        const handle = await handleFor();

        expect(await handle.maintenance.execute(PUBLIC_TABLES)).toEqual({ rows: [] });
        expect(handle.pglite.closed).toBe(false);
    });

    it("Scenario: a loaded handle sees the snapshot's table and row", async () => {
        const handle = await handleFor({ loadDataDir: snapshot });

        expect(await handle.maintenance.execute('select * from widgets')).toEqual({ rows: [WIDGET] });
    });

    it('Scenario: two handles from one Blob are isolated', async () => {
        const first = await handleFor({ loadDataDir: snapshot });
        const second = await handleFor({ loadDataDir: snapshot });

        await first.maintenance.execute('insert into widgets (id, name) values ($1, $2)', [2, 'cog']);

        expect(await widgetCount(first)).toBe(2);
        expect(await widgetCount(second)).toBe(1);
    });

    it('Scenario: truncateAllUserTables works on a loaded handle', async () => {
        const handle = await handleFor({ loadDataDir: snapshot });
        // Precondition: the snapshot's table is there to be dropped.
        expect(await handle.maintenance.execute(PUBLIC_TABLES)).toEqual({ rows: [{ tablename: 'widgets' }] });

        await handle.truncateAllUserTables();

        expect(await handle.maintenance.execute(PUBLIC_TABLES)).toEqual({ rows: [] });
    });
});

describe('Requirement: pglite-driver accepts a data directory to start from (with extensions)', () => {
    const extensions = { uuid_ossp };
    let snapshot: Snapshot;

    beforeAll(async () => {
        snapshot = await widgetsSnapshot({ extensions }, ['CREATE EXTENSION "uuid-ossp"']);
    });

    it('Scenario: extensions and loadDataDir combine', async () => {
        const handle = await handleFor({ extensions, loadDataDir: snapshot });

        const generated = await handle.maintenance.execute('select uuid_generate_v4() as id');
        expect(generated.rows).toHaveLength(1);
        const id = generated.rows[0]?.['id'];
        expect(typeof id === 'string' && id.length > 0, `expected a non-empty uuid, got ${String(id)}`).toBe(true);
        expect(await handle.maintenance.execute('select * from widgets')).toEqual({ rows: [WIDGET] });
    });
});

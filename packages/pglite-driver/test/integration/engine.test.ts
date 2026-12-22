/**
 * Delta P15 → "Requirement: A handle runs PostgreSQL 19". Pins the engine on
 * purpose: a pglite move that changes the Postgres major (or the default
 * database) turns this red and has to be a deliberate change.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createPgliteHandle, type PgliteHandle } from '@hochgi/test-kit-pglite-driver';

let handle: PgliteHandle | undefined;

afterEach(async () => {
    await handle?.close();
    handle = undefined;
});

describe('Requirement: A handle runs PostgreSQL 19', () => {
    it('Scenario: the engine is PostgreSQL 19 on database postgres', async () => {
        handle = await createPgliteHandle();

        const result = await handle.maintenance.execute(
            "select current_setting('server_version_num')::int / 10000 as major, current_database() as db",
        );

        expect(result).toEqual({ rows: [{ major: 19, db: 'postgres' }] });
    });
});

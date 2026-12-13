/**
 * @hochgi/test-kit-mysql — authentication on mysql2 3.26+, where
 * `allowPublicKeyRetrieval` is off by default (delta mysql2-326-key-retrieval).
 *
 * Uses a real MySQL 8 Testcontainer (requires Docker). The suite is skipped
 * via `describe.skipIf` when Docker is not reachable.
 *
 * This file owns its rig and its container. The server caches a user's hash
 * after one full `caching_sha2_password` authentication, and the bootstrap
 * (maintenance pool) always authenticates first, so the application pool's
 * first connection succeeds even without the option unless the cache is
 * emptied in between. Proving the application pool carries the option needs
 * an application pool that has never connected, then `FLUSH PRIVILEGES`:
 * no test here may send a statement through `adapter` before that scenario.
 */
import { execSync } from 'node:child_process';
import { createConnection } from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRig, type Rig } from '@hochgi/test-kit';
import { createProbedMysqlAdapter, type ProbedMysqlAdapter } from '@hochgi/test-kit-mysql';

// Evaluate Docker availability once at module load for describe.skipIf.
function dockerAvailable(): boolean {
    try {
        execSync('docker info', { stdio: 'ignore', timeout: 5_000 });
        return true;
    } catch {
        return false;
    }
}

const hasDocker = dockerAvailable();

/** Testcontainers' `MySqlContainer` default root password; the adapter never sets one. */
const TESTCONTAINERS_ROOT_PASSWORD = 'test';

/** What mysql2 < 3.26 prints, once per pool, for a connection option it does not know. */
const UNKNOWN_OPTION_WARNING = 'Ignoring invalid configuration option';

function consoleLine(args: ReadonlyArray<unknown>): string {
    return args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' ');
}

describe.skipIf(!hasDocker)('createProbedMysqlAdapter authenticates on mysql2 3.26+', () => {
    let rig: Rig;
    let mysql: ProbedMysqlAdapter;
    // Every console.error line written while createProbedMysqlAdapter was awaited.
    let constructionErrors: ReadonlyArray<string> = [];

    beforeAll(async () => {
        rig = createRig();
        const consoleError = vi.spyOn(console, 'error');
        try {
            mysql = await rig.attach(
                createProbedMysqlAdapter({
                    harness: rig,
                    async bootstrap(maintenance) {
                        await maintenance.execute('CREATE TABLE IF NOT EXISTS widgets (id INT PRIMARY KEY)');
                    },
                }),
            );
        } finally {
            constructionErrors = consoleError.mock.calls.map(consoleLine);
            consoleError.mockRestore();
        }
    });

    afterAll(async () => {
        await rig.close();
    });

    it('constructing the adapter writes no unknown-option warning', () => {
        expect(constructionErrors.filter((line) => line.includes(UNKNOWN_OPTION_WARNING))).toEqual([]);
    });

    it('the application pool authenticates after the cache is emptied', async () => {
        // WHEN precondition: the SUT has not sent any statement through `adapter`.
        expect(mysql.probe.calls).toHaveLength(0);

        const root = await createConnection({
            host: mysql.container.host,
            port: mysql.container.port,
            user: 'root',
            password: TESTCONTAINERS_ROOT_PASSWORD,
            allowPublicKeyRetrieval: true,
        });
        try {
            await root.query('FLUSH PRIVILEGES');
        } finally {
            await root.end();
        }

        const [rows] = await mysql.adapter.query<{ u: string }[]>('SELECT CURRENT_USER() AS u');

        expect(rows).toEqual([{ u: 'testuser@%' }]);
        expect(mysql.probe.calls).toHaveLength(1);
    });
});

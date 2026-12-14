/**
 * @hochgi/test-kit-mysql — acceptance tests.
 *
 * Uses a real MySQL 8 Testcontainer (requires Docker). The entire suite
 * is skipped via `describe.skipIf` when Docker is not reachable.
 *
 * One container is started in `beforeAll` and reused across tests; `reset()`
 * truncates user tables and re-runs bootstrap between each test.
 *
 * Mirrors the assertion style in packages/pg-kysely/test/integration/probe.test.ts.
 *
 * Acceptance (from the brief):
 *  1. A probed INSERT/SELECT round-trips through a real MySQL 8 container.
 *  2. The probe intercepts and can reject a query (simulating a DB error).
 *  3. reset() truncates user tables and re-runs bootstrap.
 *  4. seed() inserts rows via the maintenance pool (bypassing the probe).
 *  5. The probe sees every application query with sql + parameters.
 *
 * Delta mysql2-326-key-retrieval (authenticate on mysql2 3.26+): scenarios
 * "construction succeeds against a cold authentication cache" and
 * "connectionUri carries no added options" run on this suite's adapter, plus
 * the requirement's "the connection SHALL stay non-TLS" clause. The emptied-
 * cache and no-warning scenarios need an adapter of their own and live in
 * key-retrieval.test.ts.
 *
 * The describe owns the container and the hooks; its tests are registered by
 * the group functions below it, which share the suite state at module scope.
 */
import { execSync } from 'node:child_process';
import { createConnection, type Connection, type RowDataPacket } from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

/** One row of `SHOW [SESSION | GLOBAL] STATUS`. */
interface SessionStatusRow {
    readonly Variable_name: string;
    readonly Value: string;
}

/** `Ssl_cipher` is the empty string on a session that did not negotiate TLS. */
const SSL_CIPHER_STATUS = "SHOW SESSION STATUS LIKE 'Ssl_cipher'";

// Suite state, shared by the describe's hooks and the test groups it registers.
let rig: Rig;
let mysql: ProbedMysqlAdapter;
// The maintenance pool's session status, read by every bootstrap run.
let maintenanceSslCipher: ReadonlyArray<SessionStatusRow> | undefined;

describe.skipIf(!hasDocker)('createProbedMysqlAdapter', () => {
    // Start ONE container for the whole suite.
    beforeAll(async () => {
        rig = createRig();
        mysql = await rig.attach(
            createProbedMysqlAdapter({
                harness: rig,
                async bootstrap(maintenance) {
                    await maintenance.execute(
                        `CREATE TABLE IF NOT EXISTS users (
                            id    INT AUTO_INCREMENT PRIMARY KEY,
                            name  VARCHAR(255) NOT NULL,
                            email VARCHAR(255) NOT NULL
                        )`,
                    );
                    [maintenanceSslCipher] = await maintenance.query<SessionStatusRow[]>(SSL_CIPHER_STATUS);
                },
            }),
        );
    });

    afterAll(async () => {
        await rig.close();
    });

    // Clear probe state + truncate/re-bootstrap between tests.
    afterEach(async () => {
        await rig.reset();
    });

    keyRetrievalOnTheSharedAdapter();
    adapterRoundTrips();
    probeControl();
    maintenanceAndLifecycle();
});

/** Delta mysql2-326-key-retrieval scenarios that run on the shared adapter. */
function keyRetrievalOnTheSharedAdapter(): void {
    // The container is fresh, so the bootstrap's first maintenance connection
    // needs a full caching_sha2_password authentication (no cached hash yet).
    it('construction succeeds against a cold authentication cache', async () => {
        const [tables] = await mysql.adapter.query<Array<Record<string, unknown>>>("SHOW TABLES LIKE 'users'");
        expect(tables).toHaveLength(1);

        const [rows] = await mysql.adapter.query<{ u: string }[]>('SELECT CURRENT_USER() AS u');
        expect(rows).toEqual([{ u: 'testuser@%' }]);
    });

    it('connectionUri carries no added options', () => {
        const uri = new URL(mysql.container.connectionUri);

        expect(uri.protocol).toBe('mysql:');
        expect(uri.search).toBe('');
        expect(uri.username).toBe(mysql.container.username);
        expect(Number(uri.port)).toBe(mysql.container.port);
    });

    // Requirement clause "The connection SHALL stay non-TLS": TLS would also
    // authenticate on mysql:8.0, so the scenarios above cannot tell it apart.
    it('both pools connect without TLS', async () => {
        const [application] = await mysql.adapter.query<SessionStatusRow[]>(SSL_CIPHER_STATUS);

        expect(application).toEqual([{ Variable_name: 'Ssl_cipher', Value: '' }]);
        expect(maintenanceSslCipher).toEqual([{ Variable_name: 'Ssl_cipher', Value: '' }]);
    });
}

/** Statements round-trip through the probed adapter on both mysql2 protocols. */
function adapterRoundTrips(): void {
    it('round-trips INSERT → SELECT through a real MySQL 8 container', async () => {
        await mysql.adapter.execute('INSERT INTO users (name, email) VALUES (?, ?)', ['Alice', 'alice@example.com']);

        const [rows] = await mysql.adapter.query<
            {
                id: number;
                name: string;
                email: string;
            }[]
        >('SELECT id, name, email FROM users ORDER BY id');

        expect(rows).toHaveLength(1);
        expect(rows[0].name).toBe('Alice');
        expect(rows[0].email).toBe('alice@example.com');
    });

    // M4: both protocols run every statement the tests send, so results alone
    // cannot tell them apart. The server's COM_STMT_EXECUTE count can.
    it('adapter.execute() uses the prepared protocol (M4)', async () => {
        const preparedExecutions = await preparedExecutionsDuring(() =>
            mysql.adapter.execute('INSERT INTO users (name, email) VALUES (?, ?)', ['ExecuteTest', 'et@example.com']),
        );

        // At least one, not exactly one: mysql2 caches prepared statements per
        // connection, an earlier test prepares this INSERT, and the TRUNCATE in
        // reset() makes the server re-prepare it on use, which counts the
        // execution twice (and bumps Com_stmt_reprepare).
        expect(preparedExecutions).toBeGreaterThan(0);
    });

    it('adapter.query() uses the text protocol, placeholders included (M4)', async () => {
        await mysql.seed('users', [{ name: 'QueryTest', email: 'qt@example.com' }]);

        let found: unknown;
        const preparedExecutions = await preparedExecutionsDuring(async () => {
            [found] = await mysql.adapter.query('SELECT name FROM users WHERE email = ?', ['qt@example.com']);
        });

        expect(found).toEqual([{ name: 'QueryTest' }]);
        expect(preparedExecutions).toBe(0);
    });
}

/**
 * How many prepared statements the server executed while `action` ran.
 *
 * Reads `Com_stmt_execute` server-wide (`GLOBAL`) on a connection of its own,
 * on the text protocol. A session read through the adapter would depend on
 * which pooled connection serves each statement, and would itself be routed
 * by the code under test. The container serves only this file and its tests
 * run one at a time, so no other client executes prepared statements during
 * the window.
 */
async function preparedExecutionsDuring(action: () => Promise<unknown>): Promise<number> {
    const observer = await createConnection({ uri: mysql.container.connectionUri, allowPublicKeyRetrieval: true });
    try {
        const before = await globalStatementExecutions(observer);
        await action();
        return (await globalStatementExecutions(observer)) - before;
    } finally {
        await observer.end();
    }
}

async function globalStatementExecutions(observer: Connection): Promise<number> {
    const [rows] = await observer.query<RowDataPacket[]>("SHOW GLOBAL STATUS LIKE 'Com_stmt_execute'");
    return Number((rows as SessionStatusRow[])[0].Value);
}

/** The probe records, narrows, rejects and parks application statements. */
function probeControl(): void {
    it('probe sees every application query with sql and parameters', async () => {
        await mysql.adapter.execute('INSERT INTO users (name, email) VALUES (?, ?)', ['Bob', 'bob@example.com']);
        await mysql.adapter.query('SELECT * FROM users');

        expect(mysql.probe.calls).toHaveLength(2);
        expect(mysql.probe.calls[0].sql).toContain('INSERT INTO users');
        expect(mysql.probe.calls[0].parameters).toEqual(['Bob', 'bob@example.com']);
        expect(mysql.probe.calls[1].sql).toContain('SELECT * FROM users');
    });

    it('probe.sql(match) narrows by SQL text', async () => {
        await mysql.adapter.execute('INSERT INTO users (name, email) VALUES (?, ?)', ['Carol', 'carol@example.com']);
        await mysql.adapter.query('SELECT * FROM users');

        const inserts = mysql.probe.sql('INSERT INTO users (name, email) VALUES (?, ?)');
        expect(inserts.calls).toHaveLength(1);

        const selects = mysql.probe.sql(/SELECT/);
        expect(selects.calls).toHaveLength(1);
    });

    it('probe reject simulates a DB error', async () => {
        mysql.probe
            .sql(/INSERT/)
            .once()
            .reject(new Error('connection lost'));

        await expect(
            mysql.adapter.execute('INSERT INTO users (name, email) VALUES (?, ?)', ['Dave', 'dave@example.com']),
        ).rejects.toThrow('connection lost');

        // The rejected insert did not reach the DB.
        const [rows] = await mysql.adapter.query<{ count: number }[]>('SELECT COUNT(*) AS count FROM users');
        expect(rows[0].count).toBe(0);
    });

    it('probe intercept can park and then forward', async () => {
        mysql.probe
            .sql(/INSERT/)
            .always()
            .park();

        const pendingPromise = mysql.probe.sql(/INSERT/).expect.intercept();
        const insertPromise = mysql.adapter.execute('INSERT INTO users (name, email) VALUES (?, ?)', [
            'Eve',
            'eve@example.com',
        ]);

        const pending = await pendingPromise;
        expect(pending.sql).toContain('INSERT INTO users');
        expect(pending.parameters).toEqual(['Eve', 'eve@example.com']);
        pending.forward();

        await insertPromise;
        const [rows] = await mysql.adapter.query<{ name: string }[]>('SELECT name FROM users');
        expect(rows.map((r) => r.name)).toEqual(['Eve']);
    });
}

/** seed(), reset() and container metadata. */
function maintenanceAndLifecycle(): void {
    it('seed() rejects heterogeneous row shapes instead of silently dropping fields', async () => {
        await expect(
            mysql.seed('users', [
                { name: 'Dave', email: 'dave@example.com' },
                { name: 'Erin' }, // missing `email` — different shape
            ]),
        ).rejects.toThrow(/every row must have the same columns/);
    });

    it('seed() inserts rows via the maintenance pool (bypassing the probe)', async () => {
        await mysql.seed('users', [
            { name: 'Frank', email: 'frank@example.com' },
            { name: 'Grace', email: 'grace@example.com' },
        ]);

        // seed bypasses the probe — no calls recorded (reset already ran
        // in beforeEach, clearing probe state).
        expect(mysql.probe.calls).toHaveLength(0);

        const [rows] = await mysql.adapter.query<{ name: string }[]>('SELECT name FROM users ORDER BY id');
        expect(rows.map((r) => r.name)).toEqual(['Frank', 'Grace']);
    });

    it('reset() truncates user tables and re-runs bootstrap', async () => {
        await mysql.adapter.execute('INSERT INTO users (name, email) VALUES (?, ?)', ['Heidi', 'heidi@example.com']);
        const [before] = await mysql.adapter.query<{ count: number }[]>('SELECT COUNT(*) AS count FROM users');
        expect(before[0].count).toBe(1);

        await mysql.reset();

        const [after] = await mysql.adapter.query<{ count: number }[]>('SELECT COUNT(*) AS count FROM users');
        expect(after[0].count).toBe(0);
    });

    it('container metadata is exposed', async () => {
        expect(mysql.container.host).toBeTruthy();
        expect(mysql.container.port).toBeGreaterThan(0);
        expect(mysql.container.database).toBe('testdb');
        expect(mysql.container.username).toBe('testuser');
        expect(mysql.container.password).toBe('testpass');
        expect(mysql.container.connectionUri).toContain('mysql://');
    });
}

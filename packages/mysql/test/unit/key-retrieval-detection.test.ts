/**
 * @hochgi/test-kit-mysql — which pool options the factory derives from the
 * installed mysql2 (delta mysql2-326-key-retrieval, acceptance item 4a).
 *
 * Docker-free. CI installs mysql2 3.26.x, so the integration suites only ever
 * run the "recognised" path. These tests replace the three modules the
 * factory talks to, so every detection outcome runs:
 *
 * - `mysql2` — the root export's `ConnectionConfig`, swapped per test
 *   (assigns `allowPublicKeyRetrieval` / does not / absent / throws).
 * - `mysql2/promise` — `createPool` records its options and returns a pool
 *   stub whose `execute` / `query` / `end` resolve.
 * - `@testcontainers/mysql` — a `MySqlContainer` whose `start()` resolves to
 *   a started-container stub.
 *
 * The adapter is imported by package name. Its `dist/` is workspace-linked
 * and resolves outside `node_modules`, so vitest transforms it and these
 * mocks replace its imports: every test asserts on what the mocked
 * `createPool` recorded.
 */
import type { PoolOptions } from 'mysql2/promise';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRig } from '@hochgi/test-kit';
import { createProbedMysqlAdapter } from '@hochgi/test-kit-mysql';

const installed = vi.hoisted(() => ({
    /** What the mocked `mysql2` exports as `ConnectionConfig`. */
    connectionConfig: undefined as unknown,
    /** Options of every mocked `createPool` call, in call order. */
    createPoolCalls: [] as PoolOptions[],
}));

// A getter, so each test swaps the export. "No ConnectionConfig" is this key
// reading `undefined`, as a real namespace does: a vitest mock throws on a key
// its factory did not return, which no installed mysql2 would do.
vi.mock('mysql2', () => ({
    get ConnectionConfig(): unknown {
        return installed.connectionConfig;
    },
}));

vi.mock('mysql2/promise', () => ({
    createPool(options: PoolOptions) {
        installed.createPoolCalls.push(options);
        return {
            execute: async () => [[], []],
            query: async () => [[], []],
            end: async () => undefined,
        };
    },
}));

vi.mock('@testcontainers/mysql', () => {
    class MySqlContainer {
        private database = 'test';
        private username = 'test';
        private userPassword = 'test';

        withDatabase(database: string): this {
            this.database = database;
            return this;
        }

        withUsername(username: string): this {
            this.username = username;
            return this;
        }

        withUserPassword(userPassword: string): this {
            this.userPassword = userPassword;
            return this;
        }

        async start() {
            const { database, username, userPassword } = this;
            return {
                getHost: () => 'localhost',
                getPort: () => 33_306,
                getDatabase: () => database,
                getUsername: () => username,
                getUserPassword: () => userPassword,
                getConnectionUri: () => `mysql://${username}:${userPassword}@localhost:33306/${database}`,
                stop: async () => undefined,
            };
        }
    }
    return { MySqlContainer };
});

/** mysql2 3.26.0+: every instance gets the option, `false` unless asked for. */
class RecognisingConnectionConfig {
    readonly host: string;
    readonly allowPublicKeyRetrieval: boolean;

    constructor(options: { readonly allowPublicKeyRetrieval?: boolean }) {
        this.host = 'localhost';
        this.allowPublicKeyRetrieval = options.allowPublicKeyRetrieval === true;
    }
}

/** mysql2 3.0.0–3.25.x: other options are assigned, this one never is. */
class UnawareConnectionConfig {
    readonly host: string;

    constructor() {
        this.host = 'localhost';
    }
}

class ThrowingConnectionConfig {
    constructor() {
        throw new TypeError('ConnectionConfig: refused');
    }
}

interface Construction {
    readonly connectionUri: string;
    /** `createPool` options recorded while the adapter was constructed. */
    readonly createPoolCalls: ReadonlyArray<PoolOptions>;
}

async function constructWith(connectionConfig: unknown): Promise<Construction> {
    installed.connectionConfig = connectionConfig;
    const rig = createRig();
    try {
        const mysql = await rig.attach(
            createProbedMysqlAdapter({
                harness: rig,
                bootstrap: async () => undefined,
            }),
        );
        return { connectionUri: mysql.container.connectionUri, createPoolCalls: [...installed.createPoolCalls] };
    } finally {
        await rig.close();
    }
}

describe('createProbedMysqlAdapter derives the pool options from the installed mysql2', () => {
    beforeEach(() => {
        installed.connectionConfig = undefined;
        installed.createPoolCalls.length = 0;
    });

    it('the option reaches both pools when mysql2 recognises it', async () => {
        const { connectionUri, createPoolCalls } = await constructWith(RecognisingConnectionConfig);

        const byMultipleStatements = [...createPoolCalls].sort(
            (a, b) => Number(a.multipleStatements) - Number(b.multipleStatements),
        );
        expect(byMultipleStatements).toStrictEqual([
            { uri: connectionUri, multipleStatements: false, allowPublicKeyRetrieval: true },
            { uri: connectionUri, multipleStatements: true, allowPublicKeyRetrieval: true },
        ]);
    });

    it('the option is withheld when mysql2 does not recognise it', async () => {
        const { createPoolCalls } = await constructWith(UnawareConnectionConfig);

        expect(createPoolCalls).toHaveLength(2);
        expect(createPoolCalls.map((options) => 'allowPublicKeyRetrieval' in options)).toEqual([false, false]);
    });

    it('the option is passed when mysql2 exports no ConnectionConfig', async () => {
        const { createPoolCalls } = await constructWith(undefined);

        expect(createPoolCalls.map((options) => options.allowPublicKeyRetrieval)).toEqual([true, true]);
    });

    it('the option is passed when ConnectionConfig throws', async () => {
        const { createPoolCalls } = await constructWith(ThrowingConnectionConfig);

        expect(createPoolCalls.map((options) => options.allowPublicKeyRetrieval)).toEqual([true, true]);
    });
});

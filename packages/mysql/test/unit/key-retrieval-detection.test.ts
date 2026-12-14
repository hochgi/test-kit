/**
 * @hochgi/test-kit-mysql — which pool options the factory derives from the
 * installed mysql2, and what a failed bootstrap releases (delta
 * mysql2-326-key-retrieval, acceptance item 4a).
 *
 * Docker-free. CI installs mysql2 3.26.x, so the integration suites only ever
 * run the "recognised" path. These tests replace the modules the factory
 * talks to, so every detection outcome runs:
 *
 * - `mysql2` — the root export's `ConnectionConfig`, swapped per test
 *   (assigns `allowPublicKeyRetrieval` / does not / absent / throws / its
 *   read throws).
 * - `mysql2/promise` — `createPool` records its options and returns a pool
 *   stub whose `execute` / `query` resolve and whose `end` is a spy.
 * - `@testcontainers/mysql` — a `MySqlContainer` whose `start()` resolves to
 *   a started-container stub whose `stop` is a spy.
 * - `@hochgi/test-kit-sql` — the real module, with `createProbedSqlAdapter`
 *   wrapped to spy on the `dispose` of the probe root it creates. Nothing on
 *   the rig observes a leaked probe root: the rig never holds one.
 *
 * The adapter is imported by package name. Its `dist/` is workspace-linked
 * and resolves outside `node_modules`, so vitest transforms it and these
 * mocks replace its imports: every test asserts on what the mocks recorded.
 */
import type * as Sql from '@hochgi/test-kit-sql';
import type { PoolOptions } from 'mysql2/promise';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createRig } from '@hochgi/test-kit';
import { createProbedMysqlAdapter } from '@hochgi/test-kit-mysql';

/** One mocked `createPool` call. */
interface PoolStub {
    readonly options: PoolOptions;
    readonly end: Mock<() => Promise<void>>;
}

const installed = vi.hoisted(() => ({
    /** Reads what the mocked `mysql2` exports as `ConnectionConfig`; it may throw. */
    readConnectionConfig: (): unknown => undefined,
    /** Every mocked `createPool` call, in call order. */
    pools: [] as PoolStub[],
    /** The `stop` spy of every started-container stub. */
    containerStops: [] as Mock<() => Promise<void>>[],
    /** The `dispose` spy of every probe root `createProbedSqlAdapter` created. */
    probeRootDisposals: [] as Mock<() => void>[],
}));

// A getter, so each test swaps the export. "No ConnectionConfig" is this key
// reading `undefined`, as a real namespace does: a vitest mock throws on a key
// its factory did not return, which no installed mysql2 would do.
vi.mock('mysql2', () => ({
    get ConnectionConfig(): unknown {
        return installed.readConnectionConfig();
    },
}));

vi.mock('mysql2/promise', () => ({
    createPool(options: PoolOptions) {
        const end = vi.fn<() => Promise<void>>(async () => undefined);
        installed.pools.push({ options, end });
        return {
            execute: async () => [[], []],
            query: async () => [[], []],
            end,
        };
    },
}));

vi.mock('@hochgi/test-kit-sql', async (importOriginal) => {
    const actual = await importOriginal<typeof Sql>();
    return {
        ...actual,
        createProbedSqlAdapter(options: Sql.CreateProbedSqlAdapterOptions): Sql.ProbedSqlAdapter {
            const created = actual.createProbedSqlAdapter(options);
            installed.probeRootDisposals.push(vi.spyOn(created.probeRoot, 'dispose'));
            return created;
        },
    };
});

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
            const stop = vi.fn<() => Promise<void>>(async () => undefined);
            installed.containerStops.push(stop);
            return {
                getHost: () => 'localhost',
                getPort: () => 33_306,
                getDatabase: () => database,
                getUsername: () => username,
                getUserPassword: () => userPassword,
                getConnectionUri: () => `mysql://${username}:${userPassword}@localhost:33306/${database}`,
                stop,
            };
        }
    }
    return { MySqlContainer };
});

/**
 * The options a mock `ConnectionConfig` reads. Like every real mysql2 3.x
 * (whose constructor reads `options.isServer` first), each mock reads its
 * argument before anything else, so constructing one with none throws a
 * `TypeError`.
 */
interface ConnectionConfigOptions {
    readonly host?: string;
    readonly allowPublicKeyRetrieval?: boolean;
}

/** mysql2 3.26.0+: every instance gets the option, `false` unless asked for. */
class RecognisingConnectionConfig {
    readonly host: string;
    readonly allowPublicKeyRetrieval: boolean;

    constructor(options: ConnectionConfigOptions) {
        this.host = options.host ?? 'localhost';
        this.allowPublicKeyRetrieval = options.allowPublicKeyRetrieval === true;
    }
}

/** A mysql2 that declares the option on the prototype instead of on each instance. */
class InheritingConnectionConfig {
    readonly host: string;

    constructor(options: ConnectionConfigOptions) {
        this.host = options.host ?? 'localhost';
    }

    get allowPublicKeyRetrieval(): boolean {
        return false;
    }
}

/** mysql2 3.0.0–3.25.x: other options are assigned, this one never is. */
class UnawareConnectionConfig {
    readonly host: string;

    constructor(options: ConnectionConfigOptions) {
        this.host = options.host ?? 'localhost';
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

/** A `ConnectionConfig` read that returns `value`. */
function exporting(value: unknown): () => unknown {
    return () => value;
}

async function constructWith(readConnectionConfig: () => unknown): Promise<Construction> {
    installed.readConnectionConfig = readConnectionConfig;
    installed.pools.length = 0;
    const rig = createRig();
    try {
        const mysql = await rig.attach(
            createProbedMysqlAdapter({
                harness: rig,
                bootstrap: async () => undefined,
            }),
        );
        return { connectionUri: mysql.container.connectionUri, createPoolCalls: installed.pools.map((p) => p.options) };
    } finally {
        await rig.close();
    }
}

describe('createProbedMysqlAdapter derives the pool options from the installed mysql2', () => {
    beforeEach(() => {
        installed.readConnectionConfig = exporting(undefined);
        installed.pools.length = 0;
        installed.containerStops.length = 0;
        installed.probeRootDisposals.length = 0;
    });

    it('the option reaches both pools when mysql2 recognises it', async () => {
        // The property counts whether each instance owns it or inherits it.
        for (const recognising of [RecognisingConnectionConfig, InheritingConnectionConfig]) {
            const { connectionUri, createPoolCalls } = await constructWith(exporting(recognising));

            const byMultipleStatements = [...createPoolCalls].sort(
                (a, b) => Number(a.multipleStatements) - Number(b.multipleStatements),
            );
            expect(byMultipleStatements, recognising.name).toStrictEqual([
                { uri: connectionUri, multipleStatements: false, allowPublicKeyRetrieval: true },
                { uri: connectionUri, multipleStatements: true, allowPublicKeyRetrieval: true },
            ]);
        }
    });

    it('the option is withheld when mysql2 does not recognise it', async () => {
        const { createPoolCalls } = await constructWith(exporting(UnawareConnectionConfig));

        expect(createPoolCalls).toHaveLength(2);
        expect(createPoolCalls.map((options) => 'allowPublicKeyRetrieval' in options)).toEqual([false, false]);
    });

    it('the option is passed when mysql2 exports no ConnectionConfig', async () => {
        const { createPoolCalls } = await constructWith(exporting(undefined));

        expect(createPoolCalls.map((options) => options.allowPublicKeyRetrieval)).toEqual([true, true]);
    });

    it('the option is passed when ConnectionConfig throws', async () => {
        const { createPoolCalls } = await constructWith(exporting(ThrowingConnectionConfig));

        expect(createPoolCalls.map((options) => options.allowPublicKeyRetrieval)).toEqual([true, true]);
    });

    it('the option is passed when reading ConnectionConfig throws', async () => {
        // constructWith awaits construction, so a rejection fails this test.
        const { createPoolCalls } = await constructWith(() => {
            throw new TypeError('mysql2: ConnectionConfig is not readable');
        });

        expect(createPoolCalls.map((options) => options.allowPublicKeyRetrieval)).toEqual([true, true]);
    });
});

describe('createProbedMysqlAdapter releases what it acquired when bootstrap fails', () => {
    beforeEach(() => {
        installed.readConnectionConfig = exporting(RecognisingConnectionConfig);
        installed.pools.length = 0;
        installed.containerStops.length = 0;
        installed.probeRootDisposals.length = 0;
    });

    /** How often each pool was ended, the probe root disposed and the container stopped. */
    function releases(): { readonly poolEnds: number[]; readonly disposals: number[]; readonly stops: number[] } {
        return {
            poolEnds: installed.pools.map((pool) => pool.end.mock.calls.length),
            disposals: installed.probeRootDisposals.map((dispose) => dispose.mock.calls.length),
            stops: installed.containerStops.map((stop) => stop.mock.calls.length),
        };
    }

    it("construction rejects with the bootstrap's error and cleans up", async () => {
        const failure = new Error('bootstrap: CREATE TABLE refused');
        const rig = createRig();
        try {
            const construction = rig.attach(
                createProbedMysqlAdapter({
                    harness: rig,
                    bootstrap: async () => {
                        throw failure;
                    },
                }),
            );

            await expect(construction).rejects.toBe(failure);
            expect(releases()).toEqual({ poolEnds: [1, 1], disposals: [1], stops: [1] });

            // Nothing was attached, so closing the rig closes nothing a second time.
            await expect(rig.close()).resolves.toBeUndefined();
            expect(releases()).toEqual({ poolEnds: [1, 1], disposals: [1], stops: [1] });
        } finally {
            await rig.close();
        }
    });
});

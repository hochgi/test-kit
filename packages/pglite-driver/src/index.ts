/**
 * Internal PGlite lifecycle helper shared across pg-* packages.
 *
 * Per docs/architecture.md §"@hochgi/test-kit-pglite-driver — shared PGlite
 * lifecycle helper". This package is published; pg-* packages depend on it
 * directly.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { PGlite, type PGliteOptions } from '@electric-sql/pglite';

const PGLITE = '@electric-sql/pglite';

/**
 * Narrow façade over PGlite's LISTEN/NOTIFY surface. Exposed so consumers
 * (and the pg-* probed adapters) can subscribe to a channel on the SAME
 * PGlite instance the probed ORM writes through — a separately created
 * listener would be a different database and never see the notification.
 *
 * PGlite delivers notifications asynchronously after the notifying
 * statement (and its transaction) commits.
 */
export interface PgliteNotifications {
    /**
     * Subscribe to a PostgreSQL NOTIFY `channel`. Returns an unsubscribe
     * function. `pg_notify(channel, payload)` (or `NOTIFY`) issued on the
     * same PGlite instance delivers `handler` with the payload string.
     */
    listen(channel: string, handler: (payload: string) => void): Promise<() => Promise<void>>;
    /** Stop listening to `channel` (optionally only the given handler). */
    unlisten(channel: string, handler?: (payload: string) => void): Promise<void>;
}

export interface PgliteHandle {
    /** The PGlite instance. ORM packages connect through this. */
    readonly pglite: PGlite;

    /**
     * Maintenance query executor — direct PGlite, bypasses any ORM and any
     * probe wrapper. Used by pg-* `seed` and `reset` helpers so those don't
     * appear in probe.calls.
     */
    readonly maintenance: {
        execute(
            sql: string,
            parameters?: ReadonlyArray<unknown>,
        ): Promise<{ readonly rows: ReadonlyArray<Record<string, unknown>> }>;
    };

    /**
     * LISTEN/NOTIFY façade over the same PGlite instance. Subscribe to
     * channels and observe notifications issued through the probed ORM.
     */
    readonly notifications: PgliteNotifications;

    /**
     * Drop every user-created table in the public schema. Called by
     * SqlDriver.reset() implementations.
     */
    truncateAllUserTables(): Promise<void>;

    /** Dispose the PGlite instance. */
    close(): Promise<void>;
}

/**
 * Options forwarded to `new PGlite`. Only `extensions` and `loadDataDir`
 * reach PGlite; with neither given, the handle starts from an empty database.
 */
export interface CreatePgliteHandleOptions {
    /**
     * PGlite extensions to load at construction. Pass extension objects from
     * `@electric-sql/pglite/contrib/*`. Activate them inside your bootstrap
     * via `CREATE EXTENSION IF NOT EXISTS "..."`.
     */
    readonly extensions?: Record<string, unknown>;
    /**
     * A data directory to start from, typically a `Blob` from
     * `dumpDataDir('none')` of another PGlite built with the same PGlite
     * version and the same `extensions`. Each handle gets its own copy, so one
     * `Blob` can seed any number of handles.
     */
    readonly loadDataDir?: PGliteOptions['loadDataDir'];
}

/**
 * Build the `new PGlite` argument. Keys are only set when given, and with
 * neither option the result is `undefined`, as PGlite received before
 * `loadDataDir` existed.
 */
function toPgliteOptions(options?: CreatePgliteHandleOptions): PGliteOptions | undefined {
    const pgliteOptions: PGliteOptions = {};
    if (options?.extensions) {
        // Callers pass extension objects from `@electric-sql/pglite/contrib/*`;
        // the public option is typed loosely so pg-* packages need not name
        // PGlite's `Extensions` type.
        pgliteOptions.extensions = options.extensions as PGliteOptions['extensions'];
    }
    if (options?.loadDataDir !== undefined) {
        pgliteOptions.loadDataDir = options.loadDataDir;
    }
    return Object.keys(pgliteOptions).length > 0 ? pgliteOptions : undefined;
}

/**
 * The `version` of the `@electric-sql/pglite` copy this module imports, or
 * `undefined` when no `package.json` on the way up names it. pglite's
 * `exports` map does not expose `./package.json`, so resolve its entry point
 * from here and walk up to the first `package.json` that names it. Node
 * resolves a bare specifier through that package's root, so the walk ends
 * there; it only reaches the filesystem root if something other than Node's
 * resolver placed the entry. Resolving, reading or parsing can throw.
 */
function findPgliteVersion(): string | undefined {
    const entry = createRequire(import.meta.url).resolve(PGLITE);
    for (let dir = path.dirname(entry); dir !== path.dirname(dir); dir = path.dirname(dir)) {
        const manifest = path.join(dir, 'package.json');
        const parsed = existsSync(manifest)
            ? (JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown; version?: unknown })
            : {};
        if (parsed.name === PGLITE && typeof parsed.version === 'string') {
            return parsed.version;
        }
    }
    return undefined;
}

/**
 * The installed pglite version for the version-hint message, or
 * `'of unknown version'`. It runs while PGlite's own startup error is being
 * rethrown, so it never throws: an error here would replace PGlite's, and
 * the hint and its `cause` with it.
 */
function installedPgliteVersion(): string {
    const unknown = 'of unknown version';
    try {
        return findPgliteVersion() ?? unknown;
    } catch {
        return unknown;
    }
}

/**
 * Start PGlite and wait until it is ready. A data directory only loads into
 * the PGlite version (and `extensions`) that dumped it, and PGlite's own error
 * does not say so: with `loadDataDir` given, a startup failure is rethrown
 * with that hint and the original as `cause`. Without it, the failure
 * propagates unchanged.
 */
async function startPglite(options?: CreatePgliteHandleOptions): Promise<PGlite> {
    try {
        const pglite = new PGlite(toPgliteOptions(options));
        await pglite.waitReady;
        return pglite;
    } catch (err) {
        if (options?.loadDataDir === undefined) {
            throw err;
        }
        throw new Error(
            `PGlite could not start from loadDataDir. This handle runs ${PGLITE} ${installedPgliteVersion()}; ` +
                'a data directory must be dumped by the same PGlite version, with the same extensions.',
            { cause: err },
        );
    }
}

export async function createPgliteHandle(options?: CreatePgliteHandleOptions): Promise<PgliteHandle> {
    const pglite = await startPglite(options);

    const maintenance: PgliteHandle['maintenance'] = {
        async execute(sql, parameters) {
            const result = (await pglite.query(sql, parameters as unknown[] | undefined)) as { rows?: unknown[] };
            return {
                rows: (result.rows ?? []) as ReadonlyArray<Record<string, unknown>>,
            };
        },
    };

    const notifications: PgliteNotifications = {
        async listen(channel, handler) {
            const unsub = await pglite.listen(channel, handler);
            return async () => {
                await unsub();
            };
        },
        async unlisten(channel, handler) {
            await pglite.unlisten(channel, handler);
        },
    };

    return {
        pglite,
        maintenance,
        notifications,
        async truncateAllUserTables() {
            const result = await pglite.query<{ tablename: string }>(
                `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
            );
            const names = result.rows.map((r) => r.tablename);
            if (names.length === 0) return;
            const list = names.map((n) => `"${n.replace(/"/g, '""')}"`).join(', ');
            await pglite.query(`DROP TABLE IF EXISTS ${list} CASCADE`);
        },
        async close() {
            try {
                await pglite.close();
            } catch {
                // PGlite may already be closed by an ORM destroy(). Ignore.
            }
        },
    };
}

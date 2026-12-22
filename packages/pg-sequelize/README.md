# @hochgi/test-kit-pg-sequelize

PGlite-backed Sequelize v6 adapter for component tests, with the same
probe model as [`@hochgi/test-kit-pg-kysely`](../pg-kysely/README.md)
and [`@hochgi/test-kit-pg-knex`](../pg-knex/README.md).

Sequelize runs on the real [`pg`](https://www.npmjs.com/package/pg) driver,
behind Sequelize's `dialectModule` hook. `pg` talks to PGlite through
PGlite's own `@electric-sql/pglite/node-postgres` connection instead of a
socket. See [`APPENDIX.md`](../../APPENDIX.md) for the adapter-landscape
evaluation that informed this design.

## Install

```bash
npm install --save-dev @hochgi/test-kit @hochgi/test-kit-pg-sequelize sequelize
```

This package runs `@electric-sql/pglite` `^0.6.3`, which is PostgreSQL 19,
and depends on `pg` `^8.23.1`. Upgrading from 2.x? pglite 0.6 changes the
engine, the default database and the snapshot format; see
[Upgrading to 3.0](../pglite-driver/README.md#upgrading-to-30). 3.0 also
serialises `bind` values and returns results as `pg` does, so `Date`
parameters into `timestamp` columns, and `BIGINT`, `NUMERIC`, digit-only
`TEXT`, `DATE`, `INTERVAL`, range and `BYTEA` results, change; see
[Changes from 2.x](#changes-from-2x).

If your test runner needs an ESM dynamic-import flag (Jest), set:

```json
{
  "scripts": {
    "test": "NODE_OPTIONS='--experimental-vm-modules' jest --runInBand"
  }
}
```

## Quick start with `sequelize-typescript` models

```typescript
import { Sequelize } from "sequelize-typescript";
import { createRig } from "@hochgi/test-kit";
import { createProbedSequelizeAdapter } from "@hochgi/test-kit-pg-sequelize";
import Models from "../src/models";

const rig = createRig();
const db = await rig.attach(
    createProbedSequelizeAdapter({
        harness: rig,
        SequelizeClass: Sequelize,
        models: Object.values(Models),
    }),
);

// Models are registered and tables already exist on db.adapter.
const rows = await MyModel.findAll();

await rig.close();
```

The `models` option triggers `addModels(models) + sync()`. You can pass
a `bootstrap` callback alongside `models` for seed data or extra
indexes; it runs after `sync()`.

## Quick start with raw DDL

```typescript
import { Sequelize, QueryTypes } from "sequelize";
import { createRig } from "@hochgi/test-kit";
import { createProbedSequelizeAdapter } from "@hochgi/test-kit-pg-sequelize";

const rig = createRig();
const db = await rig.attach(
    createProbedSequelizeAdapter({
        harness: rig,
        bootstrap: async (s) => {
            await s.query(`
                CREATE TABLE IF NOT EXISTS users (
                    id SERIAL PRIMARY KEY,
                    name VARCHAR NOT NULL
                )
            `);
        },
    }),
);

const rows = await db.adapter.query("SELECT * FROM users", {
    type: QueryTypes.SELECT,
});
```

## What the adapter returns

```typescript
const { adapter, probe, seed, reset, close } =
    await createProbedSequelizeAdapter({
        harness: rig,
        SequelizeClass,   // optional; required when `models` is provided
        models,           // optional; sequelize-typescript model classes
        bootstrap,        // optional; runs after sync()
        preBootstrap,     // optional; runs before sync(), useful for CREATE EXTENSION
        extensions,       // optional PGlite extensions
        loadDataDir,      // optional data directory; see "Start from a snapshot"
        sequelizeOptions, // optional; merged into the internal config
    });
```

- `adapter: Sequelize` — inject this into production wiring.
- `probe: QueryProbe` — same surface as the Kysely / Knex adapters.
- `seed(table, rows)` — typed insert helper that JSON-serializes plain
  objects for JSONB columns. Uses an unprobed Sequelize so cleanup is
  not blocked by probe rules.
- `reset({ keepRules? })` — drops user tables + enum types, re-runs
  `preBootstrap`, re-registers models, re-syncs, then re-runs
  `bootstrap`.
- `close()` — disposes Sequelize and PGlite.

## PGlite extensions

```typescript
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";

const db = await rig.attach(
    createProbedSequelizeAdapter({
        harness: rig,
        SequelizeClass,
        models: Object.values(Models),
        extensions: { uuid_ossp },
        preBootstrap: async (s) => {
            await s.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
        },
    }),
);
```

## Start from a snapshot

Booting PGlite is the slow part of each adapter. To skip it, build a data
directory once per test file and pass it as `loadDataDir`. Every adapter
still gets its own fresh PGlite.

```typescript
import { PGlite } from "@electric-sql/pglite";

// Once per test file (module scope): boot, create the schema, dump.
let snapshot: Promise<Blob> | undefined;
function schemaSnapshot(): Promise<Blob> {
    snapshot ??= (async () => {
        const pg = new PGlite();
        await pg.exec("CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, name VARCHAR NOT NULL)");
        const blob = await pg.dumpDataDir("none");
        await pg.close();
        return blob;
    })();
    return snapshot;
}

// Per test: a fresh, isolated PGlite that starts with the schema in place.
const db = await rig.attach(
    createProbedSequelizeAdapter({
        harness: rig,
        loadDataDir: await schemaSnapshot(),
        bootstrap: async (s) => {
            await s.query("CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, name VARCHAR NOT NULL)");
        },
    }),
);
```

1. `dumpDataDir("none")` (uncompressed) loads faster than `"gzip"`.
2. One `Blob` can seed any number of instances. Each gets its own copy, so
   tests stay isolated.
3. The snapshot must come from the same PGlite version and the same
   `extensions` as the instances that load it. Rebuild it whenever the
   pglite version changes. If it does not load, the factory rejects before
   `preBootstrap`, `models` sync or `bootstrap` run, with an error naming
   the installed `@electric-sql/pglite` version.
4. `preBootstrap`, `models` sync and `bootstrap` still run after the load
   and after every `reset()`. They must be idempotent over the snapshot's
   state, not only over an empty `public` schema (for example,
   `CREATE TABLE IF NOT EXISTS`).

`reset()` does not restore the snapshot. It drops the user tables and enum
types in `public` and re-runs `preBootstrap`, `models` sync and `bootstrap`.

For a Drizzle `migrate()` version of this recipe, see
[`@hochgi/test-kit-pg-drizzle`](../pg-drizzle/README.md#start-from-a-snapshot).

## Result types

Results parse as they do with `pg` against a production Postgres: through
Sequelize's own type parsers first, then `pg.types` for every type
Sequelize does not parse itself. With the default parsers:

- `BIGINT` (`int8`) values come back as strings, as `pg` returns them;
- `INTEGER` values come back as numbers;
- `NUMERIC` (`DECIMAL`) values come back as strings with the column's
  scale: `numeric(10,2)` holding `12.5` comes back as `'12.50'`;
- `TEXT` values come back unchanged, so one made only of digits keeps its
  leading zeros (`'00123'`);
- `DATE` (`DATEONLY`) values come back as `'YYYY-MM-DD'` strings;
- `TIMESTAMPTZ` values come back as `Date`s;
- `INTERVAL` values come back as interval objects: `'1 day'` has `days`
  equal to `1`;
- range values (`int4range` and the like) come back as Sequelize range
  arrays of `{ value, inclusive }` bounds;
- `BYTEA` values come back as `Buffer`s;
- `TEXT[]` values come back as arrays of strings.

A parser your code registers with `pg.types.setTypeParser` applies here
too: `pg` keeps its parsers in `pg-types`, which the kit's `pg` and yours
normally share. To read `BIGINT` as a number:

```typescript
import pg from "pg";

pg.types.setTypeParser(20, (value) => Number(value)); // 20 is the int8 oid
```

## Changes from 2.x

2.x ran each statement through `pglite.query`. 3.0 runs it through `pg`, so
parameters and results behave as they do with `pg` against a production
Postgres.

**Parameters.** `bind` values are serialised by `pg`. A JS `Date` bound
into a `timestamp` (without time zone) column is written in the test
process's local time, as `pg` does in production; 2.x wrote it in UTC.
`timestamptz` columns, and values passed as `replacements` (which
Sequelize inlines itself), are unchanged.

**Results.** 2.x turned every string that looked like a number (digits,
with an optional `-` and decimal part, such as `'00123'` or `'12.50'`) into
a number, whatever the column type, and passed PGlite's own parsed values
through for the rest. 3.0 returns what `pg` returns, as listed under
[Result types](#result-types), so these values change:

- `BIGINT` and `NUMERIC` (`DECIMAL`) values are strings, not numbers;
- a `TEXT` value made only of digits stays a string and keeps its leading
  zeros (`'00123'`), instead of becoming a number;
- `DATE` (`DATEONLY`) values are `'YYYY-MM-DD'` strings;
- `INTERVAL` values are interval objects;
- range values are Sequelize range arrays;
- `BYTEA` values are `Buffer`s.

## How it works

```
SUT → Sequelize v6 → dialectModule → pg.Client → @electric-sql/pglite/node-postgres connection → PGlite (PostgreSQL 19, WASM)
```

1. PGlite runs real PostgreSQL compiled to WebAssembly — JSONB, GIN
   indexes, CTEs, and type casts behave exactly like a real Postgres.
2. Sequelize's `dialectModule` option hands Sequelize a `pg` module whose
   `Client` is the real `pg.Client`, given a connection from
   `createPgConfig(pglite)` in `@electric-sql/pglite/node-postgres`
   instead of a socket. `pg` does its own protocol handling and type
   parsing on top, as in production.
3. Each client Sequelize's pool builds gets its own connection on the same
   PGlite instance. Ending a client does not close PGlite.
4. Statements on the shared PGlite instance run one at a time, from the
   probed and the maintenance Sequelize alike, so overlapping statements
   each get their own result; a call a probe rule leaves pending has not
   reached PGlite, so it holds nothing up.

The probed Sequelize's `Client` records every `query()` as a call. That
includes `START TRANSACTION;`, `COMMIT;` and `ROLLBACK;`, and the two
statements Sequelize sends when a client connects: a `pg_type` lookup
starting `WITH ranges AS`, then `SHOW SERVER_VERSION`. The maintenance
Sequelize (`bootstrap`, `seed`, `reset`) uses the same `Client` without the
probe, so its statements are not calls.

The `Client` classes close over the PGlite instance rather than passing
it through config, to prevent Sequelize's internal `lodash.cloneDeep`
from crashing on PGlite's WASM buffers.

## Plumbing tip: registering the waiter before Sequelize runs the query

Sequelize can dispatch a query in the same synchronous turn:

```typescript
const pendingPromise = db.probe.expect.intercept();
const queryPromise = new Promise((resolve, reject) => {
    setImmediate(() => {
        db.adapter
            .query("SELECT * FROM orders", { type: QueryTypes.SELECT })
            .then(resolve)
            .catch(reject);
    });
});

const pending = await pendingPromise;
pending.forward();
await queryPromise;
```

## Known limitations / gotchas

- **Sequelize v6 only.** Sequelize v7 removes `dialectModule` /
  `dialectModulePath`; this approach will not work with v7+ without an
  alternative mechanism.
- **A `bind` value `pg` cannot serialise also fails the next statement.**
  A circular object, or a `toPostgres` that throws, rejects its own query
  (for example `Converting circular structure to JSON`), as with `pg` in
  production. PGlite's node-postgres connection has by then half-written
  that statement into a message buffer it shares across connections, so
  the next statement on the adapter rejects with `invalid message format`.
  The statement after that runs normally.
- **Raw multi-statement queries work, except with `bind`.**
  `adapter.query("select 1; select 2")` runs as one simple query, and so
  does a query with `replacements`, which Sequelize inlines. With `bind`,
  `pg` prepares the statement, and Postgres allows one command per
  prepared statement, as on a real server.
- **UUID column validation.** PGlite enforces `DataType.UUID` strictly.
  Use proper UUID strings (e.g. `crypto.randomUUID()`) when seeding —
  arbitrary string IDs like `'test-report-1'` fail with
  `invalid input syntax for type uuid`.
- **`reset()` drops enum types.** Unlike a real Postgres DB, PGlite has
  no migration history. `reset()` drops tables **and** enum types so
  that `sync()` can recreate them cleanly on each test.
- **`uuid_generate_v4()` column defaults.** PGlite does not load
  `uuid-ossp` automatically. Either pass `extensions: { uuid_ossp }`
  and activate in `preBootstrap`, or shim manually:
  `CREATE OR REPLACE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS $$SELECT gen_random_uuid()$$`.

## See also

- [`@hochgi/test-kit-pg-kysely`](../pg-kysely/README.md),
  [`@hochgi/test-kit-pg-knex`](../pg-knex/README.md), and
  [`@hochgi/test-kit-pg-drizzle`](../pg-drizzle/README.md) — siblings
  with identical probe semantics.
- [`docs/api-surface.md`](../../docs/api-surface.md) — `QueryProbe`
  reference.
- [`APPENDIX.md`](../../APPENDIX.md) — adapter-landscape evaluation.


# @hochgi/test-kit-pg-knex

PGlite-backed Knex adapter for component tests, with the same probe
model as [`@hochgi/test-kit-pg-kysely`](../pg-kysely/README.md). Uses
[`knex-pglite`](https://www.npmjs.com/package/knex-pglite); requires
**Knex 3.x**.

## Install

```bash
npm install --save-dev @hochgi/test-kit @hochgi/test-kit-pg-knex knex
```

This package runs `@electric-sql/pglite` `^0.6.3`, which is PostgreSQL 19.
Upgrading from 2.x? pglite 0.6 changes the engine, the default database
and the snapshot format; see
[Upgrading to 3.0](../pglite-driver/README.md#upgrading-to-30).

## Quick start

```typescript
import { createRig } from "@hochgi/test-kit";
import { createProbedKnexAdapter } from "@hochgi/test-kit-pg-knex";
import knexStringcase from "knex-stringcase";
import type { Knex } from "knex";

async function bootstrap(db: Knex) {
    await db.schema.createTable("users", (t) => {
        t.increments("id").primary();
        t.string("name").notNullable();
    });
}

const rig = createRig();
const db = await rig.attach(
    createProbedKnexAdapter({
        harness: rig,
        // Same camelCase ↔ snake_case behavior as production `Knex(knexStringcase({...}))`
        knexConfig: knexStringcase({}),
        bootstrap,
    }),
);

await db.seed("users", [{ name: "Alice" }]);
const rows = await db.adapter("users").select("*");
expect(rows).toEqual([{ id: 1, name: "Alice" }]);

await rig.close();
```

## What the adapter returns

```typescript
const { adapter, probe, seed, reset, close } =
    await createProbedKnexAdapter({
        harness: rig,
        bootstrap,
        knexConfig,  // optional; merged into the internal config (client/connection/pool ignored)
        extensions,  // optional PGlite extensions
        loadDataDir, // optional data directory; see "Start from a snapshot"
    });
```

- `adapter: Knex` — inject this into production wiring.
- `probe: QueryProbe` — same surface as the Kysely adapter.
- `seed(table, rows)` — insert helper; JSON-serializes plain objects for
  JSONB columns. Uses an unprobed Knex internally so cleanup is not
  blocked by probe rules.
- `reset({ keepRules? })` — drops user tables in `public` and re-runs
  `bootstrap`.
- `close()` — destroys Knex and closes PGlite.

## PGlite extensions

```typescript
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";

const db = await rig.attach(
    createProbedKnexAdapter({
        harness: rig,
        extensions: { uuid_ossp },
        bootstrap: async (k) => {
            await k.raw('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
            await k.schema.createTable("users", (t) => {
                t.uuid("id").defaultTo(k.raw("uuid_generate_v4()")).primary();
                t.string("name").notNullable();
            });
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
    createProbedKnexAdapter({
        harness: rig,
        loadDataDir: await schemaSnapshot(),
        bootstrap: async (k) => {
            await k.raw("CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, name VARCHAR NOT NULL)");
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
   `bootstrap` with an error naming the installed `@electric-sql/pglite`
   version.
4. `bootstrap` still runs after the load and after every `reset()`. It must
   be idempotent over the snapshot's state, not only over an empty `public`
   schema (for example, `CREATE TABLE IF NOT EXISTS`).

`reset()` does not restore the snapshot. It drops the user tables in
`public` and re-runs `bootstrap`.

For a Drizzle `migrate()` version of this recipe, see
[`@hochgi/test-kit-pg-drizzle`](../pg-drizzle/README.md#start-from-a-snapshot).

## Plumbing tip: registering the waiter before Knex runs the query

Knex can dispatch a query in the same synchronous turn as the chain is
built. To intercept it, register the `expect.intercept` waiter
**before** the query is scheduled:

```typescript
const pendingPromise = db.probe.expect.intercept();
const queryPromise = new Promise((resolve, reject) => {
    setImmediate(() => {
        db.adapter("orders").select("*").then(resolve).catch(reject);
    });
});

const pending = await pendingPromise;
pending.forward();
await queryPromise;
```

## Why `connection` is a function

Knex deep-clones a plain `{ pglite }` connection object, which breaks
PGlite internals. This package uses `connection: () => ({ pglite })`,
as supported by `knex-pglite`.

## See also

- [`@hochgi/test-kit-pg-kysely`](../pg-kysely/README.md) — the same
  model with a Kysely-typed adapter; identical probe surface.
- [`@hochgi/test-kit-pg-sequelize`](../pg-sequelize/README.md) and
  [`@hochgi/test-kit-pg-drizzle`](../pg-drizzle/README.md) — siblings
  with identical probe semantics.
- [`docs/api-surface.md`](../../docs/api-surface.md) — `QueryProbe`
  reference.


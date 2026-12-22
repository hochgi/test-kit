# @hochgi/test-kit-pglite-driver

Shared PGlite lifecycle helper used by the `pg-*` packages. It constructs a
PGlite instance, exposes a maintenance query path that bypasses the probe, and
disposes the instance on close.

This package **is published**. You typically consume it through
[`@hochgi/test-kit-pg-kysely`](../pg-kysely/README.md),
[`@hochgi/test-kit-pg-knex`](../pg-knex/README.md),
[`@hochgi/test-kit-pg-sequelize`](../pg-sequelize/README.md), or
[`@hochgi/test-kit-pg-drizzle`](../pg-drizzle/README.md) rather than
installing it directly.

## PGlite and PostgreSQL versions

This package runs `@electric-sql/pglite` `^0.6.3`, which is PostgreSQL 19.
The pglite minor picks the Postgres major for every test, so a pg-* test
runs PostgreSQL 19 whatever your production Postgres is. The default
database and user are both `postgres`.

A `loadDataDir` snapshot only loads into the pglite version that dumped it.
Rebuild your snapshots whenever the pglite version changes.

## `createPgliteHandle`

```typescript
import { createPgliteHandle } from "@hochgi/test-kit-pglite-driver";

const handle = await createPgliteHandle({ extensions, loadDataDir });
```

Both options are optional. `extensions` are PGlite extension objects from
`@electric-sql/pglite/contrib/*`. `loadDataDir` is a data directory to start
from, typically a `Blob` from `dumpDataDir("none")` of a PGlite built with
the same PGlite version and `extensions`. With neither, the handle starts
from an empty database.

If PGlite cannot start from `loadDataDir`, `createPgliteHandle` rejects with
an `Error` that names the installed `@electric-sql/pglite` version and says
the data directory must be dumped by the same PGlite version, with the same
`extensions`. PGlite's own error is its `cause`. Without `loadDataDir`, a
startup failure propagates unchanged.

See [`docs/architecture.md`](../../docs/architecture.md) for how the pg-*
packages wire this into `SqlDriver`.

## Upgrading to 3.0

3.0 moves `@electric-sql/pglite` from `^0.3.2` to `^0.6.3`. The four pg-*
packages moved to 3.0 with it, for the same reasons:

1. **PostgreSQL 17.5 → 19.0.** Every handle now runs PostgreSQL 19.0.
2. **The default database is `postgres`**, not `template1`.
   `current_database()` returns `postgres`. The default user is still
   `postgres`.
3. **Rebuild your `loadDataDir` snapshots.** A data directory dumped by
   pglite 0.3 does not load into 0.6. Dump it again with the new version.
   An unloadable data directory now rejects with the version hint described
   under [`createPgliteHandle`](#createpglitehandle), with PGlite's
   `PGlite failed to initialize properly` as its `cause`.
4. **Extensions outside `@electric-sql/pglite/contrib/*` are separate npm
   packages.** `vector`, `pg_ivm`, `pgtap`, `pg_uuidv7`, `age` and
   `pg_hashids` are no longer subpaths of `@electric-sql/pglite`. Install
   the extension's own package and pass its extension object in
   `extensions`. The `contrib/*` extensions, such as `uuid_ossp`, are
   unchanged.
5. **`PgliteHandle.pglite` is pglite 0.6's `PGlite`.** A value your own
   code types as `PGlite` must come from the same `@electric-sql/pglite`
   0.6 copy.
6. **A transaction that swallowed a failed statement now rejects.** In
   `PgliteHandle.pglite.transaction(...)`, and so in pg-drizzle's
   `adapter.transaction(...)`, a callback that catches a failed statement
   and returns normally rejects with
   `Transaction was rolled back instead of committed`. On 0.3 it resolved. The rows roll back either way, as
   Postgres aborts a transaction after any failed statement. To recover
   inside a transaction, run the statement that may fail in a savepoint (a
   nested transaction).
7. **`close()` waits for an open transaction.** PGlite 0.6's `close()`
   waits until every transaction has ended, so a transaction whose callback
   never finishes keeps `PgliteHandle.close()` pending. On 0.3 it closed
   anyway. pg-drizzle's `close()` first stops its probe and rejects the
   calls held inside a transaction, so the transaction rolls back and its
   `rig.close()` completes (see
   [pg-drizzle: one transaction at a time](../pg-drizzle/README.md#limitation-one-transaction-at-a-time)).

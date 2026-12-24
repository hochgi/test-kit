# pglite-driver and the pg-* family

Current truth for `createPgliteHandle` in `@hochgi/test-kit-pglite-driver`
(`packages/pglite-driver/src`) and for what the PGlite family shares: the one
`@electric-sql/pglite` copy and the PostgreSQL major that `pglite-driver`,
`pg-drizzle`, `pg-kysely`, `pg-knex` and `pg-sequelize` run, the
`loadDataDir` option the four pg-* adapters forward to the driver,
pg-sequelize's connection to PGlite, and what the five READMEs state.
pg-drizzle's own requirements live in `pg-drizzle.md`. The family's major and
its sibling ranges live in `core-public-api.md`.

Folded from the GH-30 delta, preserved at
`docs/internal/archive/2026-12-02-GH-30-pglite-load-data-dir/delta.md`.
Ticket: https://github.com/hochgi/test-kit/issues/30

Also folded from the P15 delta (pglite `^0.3.2` → `^0.6.3`, PostgreSQL 19,
major 3), preserved at
`docs/internal/archive/2026-12-22-P15-pglite-0.6/delta.md` (packet beside
it). PR: hochgi/test-kit#64, which supersedes Dependabot PRs #27 (closed) and
#44. Each P15 requirement carries a Rung paragraph with the decisions that
shaped it; the delta keeps the full table.

**Semver (GH-30).** Minor, five packages. The surface only widens: one new optional
option on one driver function and four adapter factories. With the option
absent, every package behaves exactly as today.

| Package | From | To |
| --- | --- | --- |
| `@hochgi/test-kit-pglite-driver` | 2.0.1 | 2.1.0 |
| `@hochgi/test-kit-pg-drizzle` | 2.0.0 | 2.1.0 |
| `@hochgi/test-kit-pg-kysely` | 2.0.2 | 2.1.0 |
| `@hochgi/test-kit-pg-knex` | 2.0.3 | 2.1.0 |
| `@hochgi/test-kit-pg-sequelize` | 2.0.2 | 2.1.0 |

The four pg-* packages move their `@hochgi/test-kit-pglite-driver` dependency
from `^2.0.0` to `^2.1.0` (they need the new option). No peer range moves.

The feature is a pass-through. The kit does not build, cache, or own a
snapshot; the consumer creates the `Blob` (typically once per test file) and
decides its lifetime. Every adapter still gets its own PGlite instance, so
isolation per test is unchanged. The Goldilocks boundary does not move: the
probe still sits at the ORM's PGlite client, and loading a data directory
happens before any statement exists.

**Semver (P15).** Major, five packages. Core and the other eight packages do
not move.

| Package | From | To |
| --- | --- | --- |
| `@hochgi/test-kit-pglite-driver` | 2.1.0 | 3.0.0 |
| `@hochgi/test-kit-pg-drizzle` | 2.1.0 | 3.0.0 |
| `@hochgi/test-kit-pg-kysely` | 2.1.0 | 3.0.0 |
| `@hochgi/test-kit-pg-knex` | 2.1.0 | 3.0.0 |
| `@hochgi/test-kit-pg-sequelize` | 2.1.0 | 3.0.0 |

Why it is breaking, for consumers:

- **Engine:** tests run PostgreSQL 19.0 instead of 17.5, and the default
  database is now `postgres`, not `template1`.
- **Types:** `PgliteHandle.pglite` is pglite 0.6's `PGlite`.
- **pg-drizzle peer:** it moves from `^0.3.2` to `^0.6.3`.
- **Snapshots:** a `loadDataDir` snapshot dumped by pglite 0.3 no longer
  loads.
- **Extensions:** extension objects outside `@electric-sql/pglite/contrib/*`
  (`vector`, `pg_ivm`, `pgtap`, `pg_uuidv7`, `age`, `pg_hashids`) now come
  from separate npm packages.
- **Transactions:** in `PgliteHandle.pglite.transaction(...)`, and so in
  pg-drizzle's `adapter.transaction(...)`, a callback that catches a failed
  statement and returns now rejects with `Transaction was rolled back
  instead of committed` (it resolved on 0.3; the rows roll back either way).
  `PgliteHandle.close()` now waits for an open transaction. pg-drizzle's
  `close()` therefore stops its probe and rejects the calls held inside a
  transaction first, so the transaction rolls back and `rig.close()`
  completes (on 2.x those calls were left unsettled). A statement that
  reaches the probe after `close()` starts rejects with `Harness is closed.`.
- **pg-sequelize parameters:** `bind` values are serialised by `pg`, as in
  production. A JS `Date` bound into a `timestamp` (without time zone) column
  is written in the process's local time; 2.x wrote it in UTC.
- **pg-sequelize results:** values come back as Sequelize on `pg` returns
  them against a real server. 2.x turned every string of digits into a
  number and passed PGlite's own parsed values through. In 3.0:
  - `BIGINT` and `NUMERIC` (`DECIMAL`) values are strings;
  - a `TEXT` value made only of digits keeps its leading zeros;
  - `DATE` (`DATEONLY`) values are `'YYYY-MM-DD'` strings;
  - `INTERVAL` values are interval objects;
  - range values are Sequelize range arrays;
  - `BYTEA` values are `Buffer`s.

The pg-* packages keep `@hochgi/test-kit` as a peer at `^2.0.0`, and move
their `@hochgi/test-kit-pglite-driver` dependency to `^3.0.0`.

No public option, type name or export is added or removed. One error changes:
`createPgliteHandle` (and therefore each pg-* factory) rejects with a
version hint when `loadDataDir` cannot be started from. pg-sequelize swaps its
adapter for `pg` over PGlite's first-party `@electric-sql/pglite/node-postgres`
connection. What the probe records does not change: the same statements
are calls before and after. The Goldilocks boundary does not move.

## Requirements

### Requirement: The PGlite family resolves one pglite 0.6 copy
`packages/pglite-driver`, `packages/pg-kysely`, `packages/pg-knex` and
`packages/pg-sequelize` SHALL declare `@electric-sql/pglite` in
`dependencies` at `^0.6.3`, and SHALL NOT declare it in `peerDependencies`.

`packages/pg-drizzle` SHALL declare it in `peerDependencies` and in
`devDependencies`, both at `^0.6.3`. Its peer range SHALL equal
`packages/pglite-driver`'s dependency range, so npm installs one copy for
both. `examples/pg-drizzle-rls` SHALL declare it in `devDependencies` at
`^0.6.3`, and SHALL depend on `@hochgi/test-kit-pg-drizzle` at `^3.0.0`, so
npm keeps linking the workspace pg-drizzle instead of fetching a published
2.x whose pglite peer is `^0.3.2`.

`packages/pg-kysely` SHALL depend on `kysely-pglite-dialect` at `^1.5.0`,
the first release whose peer range admits pglite 0.6.

The root `package.json` SHALL NOT override `@electric-sql/pglite`.
`package-lock.json` SHALL hold exactly one `@electric-sql/pglite` package
entry, at `node_modules/@electric-sql/pglite`, on version `0.6.x`.

Rung (P15): requested and asked, plus source.
- **Range.** `^0.6.3` everywhere (requested, P15, user-approved 2026-12-22).
  The floor is the version verified. 0.6.2 also fixed rollback handles and
  the `dumpDataDir` checkpoint.
- **Dependency, not peer.** A regular dependency in pglite-driver, pg-kysely,
  pg-knex and pg-sequelize. pg-drizzle keeps its existing peer, equal to the
  driver's range (asked, user, 2026-12-22). The kit is dev-only, and every
  hazard a second copy causes is loud: a snapshot throws at construction, and
  a `PGlite` type mismatch fails to compile.
- **The dialect.** `kysely-pglite-dialect` 1.4.0 stopped at `^0.5.0`; 1.5.0
  (czeidler/kysely-pglite-dialect#12) widened its peer to `0.x` (packet).
- **The example's range.** `^3.0.0`, so the workspace copy stays linked.
  `^2.0.0` would fetch the published 2.x, whose pglite peer is `^0.3.2`
  (source, phase 2).
- **Lockfile.** One copy. A plain `npm install` keeps a stale root 0.3.16
  entry that drizzle-orm's optional peer pins, so regenerating the lockfile
  needs `npm dedupe` (source, spike). hochgi/test-kit#64 dropped that entry and
  re-resolved instead, which reaches the same tree without dedupe's churn.

#### Scenario: every pglite range in the family is ^0.6.3
- **WHEN** the `package.json` of `pglite-driver`, `pg-kysely`, `pg-knex`, `pg-sequelize`, `pg-drizzle` and `examples/pg-drizzle-rls` are parsed
- **THEN** `dependencies["@electric-sql/pglite"]` is `^0.6.3` for the first four, none of the four has it in `peerDependencies`, pg-drizzle has it at `^0.6.3` in both `peerDependencies` and `devDependencies`, and the example has it at `^0.6.3` in `devDependencies`

#### Scenario: pg-drizzle's pglite peer equals pglite-driver's pglite dependency
- **WHEN** both manifests are parsed
- **THEN** `pg-drizzle`'s `peerDependencies["@electric-sql/pglite"]` is the same string as `pglite-driver`'s `dependencies["@electric-sql/pglite"]`

#### Scenario: the example links the 3.x workspace pg-drizzle
- **WHEN** `examples/pg-drizzle-rls/package.json` is parsed
- **THEN** `dependencies["@hochgi/test-kit-pg-drizzle"]` is `^3.0.0`

#### Scenario: pg-kysely's dialect admits pglite 0.6
- **WHEN** `packages/pg-kysely/package.json` is parsed
- **THEN** `dependencies["kysely-pglite-dialect"]` is `^1.5.0`

#### Scenario: the lockfile holds one pglite copy and the root does not override it
- **WHEN** the root `package.json` and `package-lock.json` are parsed
- **THEN** the root has no `overrides["@electric-sql/pglite"]`, and exactly one key of the lockfile's `packages` map ends in `node_modules/@electric-sql/pglite`, namely `node_modules/@electric-sql/pglite`, whose `version` starts with `0.6.`

### Requirement: A handle runs PostgreSQL 19
A handle from `createPgliteHandle()` SHALL run PostgreSQL major 19, and its
default database SHALL be `postgres`. This pins the engine on purpose: a
future pglite move that changes the Postgres major fails this requirement
and has to be a deliberate change.

Rung (P15): requested (P15: make Postgres drift visible). The pglite minor
chooses the Postgres major for every consumer test: 0.3.16 ran 17.5, 0.5.0
moved to 18.3, and 0.6.0 to 19.0. The default database moved from
`template1` to `postgres` in 0.4.0 (packet). Drift is the one silent risk
that reaches production, and neither a peer nor a dependency on pglite fixes
it, so a test pins it.

#### Scenario: the engine is PostgreSQL 19 on database postgres
- **WHEN** `createPgliteHandle()` is awaited and `maintenance.execute("select current_setting('server_version_num')::int / 10000 as major, current_database() as db")` runs
- **THEN** it returns `{ rows: [{ major: 19, db: 'postgres' }] }`

### Requirement: pglite-driver accepts a data directory to start from
`CreatePgliteHandleOptions` SHALL carry
`readonly loadDataDir?: PGliteOptions['loadDataDir']` (that is,
`Blob | File`), documented next to `extensions`. `createPgliteHandle` SHALL
construct its PGlite with that data directory when `loadDataDir` is given,
so the handle's `pglite`, `maintenance`, `notifications` and
`truncateAllUserTables()` all operate on the loaded state. When
`loadDataDir` is `undefined`, the handle SHALL start from an empty database,
and no `loadDataDir` key SHALL reach `new PGlite`.

#### Scenario: without loadDataDir the database starts empty
- **WHEN** `createPgliteHandle()` is awaited with no options
- **THEN** `maintenance.execute` of `select tablename from pg_tables where schemaname = 'public'` returns no rows, and `pglite.closed` is `false`

#### Scenario: a loaded handle sees the snapshot's table and row
- **WHEN** a PGlite holding table `widgets` with one row is dumped with `dumpDataDir('none')`, and `createPgliteHandle({ loadDataDir: blob })` is awaited
- **THEN** `maintenance.execute('select * from widgets')` on the new handle returns that row

#### Scenario: two handles from one Blob are isolated
- **WHEN** two handles are created from the same `Blob` and a row is inserted through the first handle's `maintenance`
- **THEN** the first handle counts two rows in `widgets` and the second still counts one

#### Scenario: truncateAllUserTables works on a loaded handle
- **WHEN** `truncateAllUserTables()` is awaited on a handle loaded from the snapshot
- **THEN** no table remains in the `public` schema

#### Scenario: extensions and loadDataDir combine
- **WHEN** `createPgliteHandle({ extensions: { uuid_ossp }, loadDataDir: blob })` is awaited, where `blob` was dumped from a PGlite constructed with the same `extensions` that ran `CREATE EXTENSION "uuid-ossp"`
- **THEN** `maintenance.execute('select uuid_generate_v4() as id')` returns one row with a non-empty `id`, and the snapshot's `widgets` row is visible

### Requirement: A data directory PGlite cannot start from fails with a version hint
When `loadDataDir` is given and PGlite does not start from it (construction
throws, or `waitReady` rejects), `createPgliteHandle` SHALL reject with an
`Error` that:

- has a `message` containing `@electric-sql/pglite <version>`, where
  `<version>` is the `version` field of the `@electric-sql/pglite` package
  the handle runs;
- has a `message` containing the phrase `same PGlite version`, telling the
  reader that the snapshot must be dumped by that pglite version with the
  same `extensions`;
- has PGlite's original error as its `cause`.

When `loadDataDir` is `undefined`, including when `createPgliteHandle` is
called with no options at all, a startup failure SHALL propagate unchanged,
without wrapping.

When the installed version cannot be determined, `<version>` SHALL be the
words `of unknown version`, and the rejection SHALL otherwise be the same:
looking up the version SHALL NOT replace PGlite's error.

Each pg-* factory SHALL surface the same rejection, and SHALL NOT invoke
`bootstrap` (pg-sequelize: `preBootstrap`, `models` sync or `bootstrap`).

Rung (P15): requested (P15 mitigation 2, user-approved), plus source.
- **Only with `loadDataDir`.** In a 0.6.3 experiment an empty `Blob` and a
  0.3.16 dump both reject with `PGlite failed to initialize properly`, which
  names neither the version nor the fix. The hint is added only when
  `loadDataDir` is set, names the installed pglite version and
  `same PGlite version`, and keeps the original as `cause`.
- **Without `loadDataDir`.** A startup failure propagates unchanged. In the
  same experiment, an extension whose `setup` throws rejects `waitReady` with
  that error.
- **Fixture.** `new Blob([])`, which rejects cleanly. A random-bytes `Blob`
  also throws an uncaught zlib error that kills the process (see Out of
  scope).
- **Module-replacing scenarios.** The no-options and unknown-version paths
  cannot be reached through real PGlite. Phase 5's `options?.loadDataDir` and
  version-lookup `catch` mutants survived until two scenarios replaced a
  module in the test.

#### Scenario: an unloadable data directory rejects with the version hint
- **WHEN** `createPgliteHandle({ loadDataDir: new Blob([]) })` is awaited
- **THEN** it rejects with an `Error` whose `message` contains `@electric-sql/pglite ` followed by the `version` from the installed `@electric-sql/pglite/package.json`, and contains `same PGlite version`; and whose `cause` is an `Error` with message `PGlite failed to initialize properly`

#### Scenario: without loadDataDir a startup failure is not wrapped
- **WHEN** `createPgliteHandle({ extensions: { bad } })` is awaited, where `bad` is an extension whose `setup` rejects with `new Error('boom from extension setup')`
- **THEN** it rejects with an `Error` whose `message` is exactly `boom from extension setup`, and whose message does not contain `same PGlite version`

#### Scenario: with no options at all a startup failure is not wrapped
- **WHEN** `createPgliteHandle()` is awaited, with no argument, and PGlite's startup rejects with `new Error('boom from PGlite startup')` (the test replaces `@electric-sql/pglite`'s `PGlite` with one whose `waitReady` rejects so)
- **THEN** it rejects with an `Error` whose `message` is exactly `boom from PGlite startup`

#### Scenario: an unknown pglite version still yields the hint
- **WHEN** `createPgliteHandle({ loadDataDir: new Blob([]) })` is awaited while resolving `@electric-sql/pglite` from `node:module`'s `createRequire` throws (the test replaces `createRequire` so)
- **THEN** it rejects with an `Error` whose `message` contains `@electric-sql/pglite of unknown version` and `same PGlite version`, and whose `cause` is an `Error` with message `PGlite failed to initialize properly`

#### Scenario: each pg-* factory surfaces the hint without bootstrapping
Applies to each of `createProbedDrizzleAdapter`, `createProbedKyselyAdapter`,
`createProbedKnexAdapter` and `createProbedSequelizeAdapter`.
- **WHEN** the factory is awaited with `loadDataDir: new Blob([])` and a `bootstrap` that counts its invocations
- **THEN** it rejects with an `Error` whose `message` contains `same PGlite version`, and the bootstrap ran zero times

### Requirement: pg-* adapters forward loadDataDir
`CreateProbedDrizzleAdapterOptions`, `CreateProbedKyselyAdapterOptions`,
`CreateProbedKnexAdapterOptions` and `CreateProbedSequelizeAdapterOptions`
SHALL each carry `readonly loadDataDir?: Blob | File`, documented next to
`extensions`, and each factory SHALL pass it to `createPgliteHandle`
together with `extensions`. Everything that follows construction
SHALL run over the loaded state:

- pg-drizzle, pg-kysely, pg-knex: `bootstrap` runs once at construction,
  after the load, and again after every `reset()`.
- pg-sequelize: `preBootstrap`, `models` sync (`sync({ force: false })`)
  and `bootstrap`, each when configured, run at construction after the load
  and again after every `reset()`.

`reset()` SHALL behave the same on a loaded adapter: drop every
user table in `public` (pg-sequelize: and its enum types), then re-run the
bootstrap steps above. It SHALL NOT restore the snapshot.

Statements the SUT sends through the probed `adapter` against the loaded
database SHALL be calls exactly as on an empty database. The bootstrap
steps, `seed`, and `pglite.maintenance` / unprobed reads SHALL NOT be calls.

The scenarios below apply to each of the four adapters. "The snapshot" is a
`Blob` from `dumpDataDir('none')` of a PGlite holding table `widgets` with
one row; "an idempotent bootstrap" creates `widgets` with
`CREATE TABLE IF NOT EXISTS` (pg-sequelize: the same raw DDL as `bootstrap`,
no `models`).

#### Scenario: the adapter sees the snapshot's data
- **WHEN** the adapter is created with `loadDataDir: snapshot` and an idempotent bootstrap
- **THEN** a select through the probed `adapter` returns the snapshot's row, and an unprobed read of `widgets` returns the same row (pg-drizzle, pg-kysely: through `pglite.maintenance`; pg-knex, pg-sequelize: through `seed`'s maintenance path, asserted by counting rows after seeding one more)

#### Scenario: bootstrap runs once after the load
- **WHEN** the adapter is created with `loadDataDir: snapshot` and an idempotent bootstrap that counts its invocations and reads `widgets`
- **THEN** construction resolves, the bootstrap ran exactly once, and inside it the snapshot's row was already visible

#### Scenario: reset on a loaded adapter drops user tables and re-bootstraps
- **WHEN** the adapter is created with `loadDataDir: snapshot` and an idempotent bootstrap, and `rig.reset()` is awaited
- **THEN** the bootstrap has run twice, `widgets` exists, and a select through the probed `adapter` returns no rows

#### Scenario: probing is unaffected by the load
- **WHEN** the adapter is created with `loadDataDir: snapshot`, the test seeds one row, and the SUT selects from `widgets` through the probed `adapter`
- **THEN** `probe.calls` holds exactly one call, the select, and none from bootstrap or seed; the select returns the snapshot's row and the seeded row (pg-sequelize: the probed Sequelize also records its own connect-time statements — a `pg_type` range lookup and `SHOW SERVER_VERSION` — on an empty database too, so there the THEN is: the only call touching `widgets` is the select, and no `create` / `insert` statement is a call)

### Requirement: Snapshot recipe is documented
`packages/pg-drizzle/README.md` SHALL carry a "Start from a snapshot"
section showing: a module-scope, once-per-file builder that boots a PGlite,
runs Drizzle `migrate()` with `migrationsSchema: 'public'`, and returns
`dumpDataDir('none')`; and a per-test `createProbedDrizzleAdapter` call
with `loadDataDir: await migratedSnapshot()` and a `bootstrap` that runs the
same `migrate()` with `migrationsSchema: 'public'`. The section SHALL state
that:

1. `dumpDataDir('none')` (uncompressed) loads faster than `'gzip'`;
2. one `Blob` can seed any number of instances, each with its own copy;
3. the snapshot must come from the same PGlite version and the same
   `extensions` as the instances that load it;
4. `bootstrap` must be idempotent over the snapshot's state, not only over
   an empty `public` schema.

The pg-kysely, pg-knex and pg-sequelize READMEs SHALL each carry a short
"Start from a snapshot" section with an ORM-neutral builder
(`new PGlite()`, raw DDL, `dumpDataDir('none')`), the four statements above,
and a link to the pg-drizzle recipe.

`docs/api-surface.md` SHALL list `loadDataDir?: Blob | File` in all four
factory option sketches and in the adapter-specific construction options
list, and SHALL name `loadDataDir` in `CreatePgliteHandleOptions`.

#### Scenario: api-surface lists loadDataDir on every pg factory
- **WHEN** the `CreateProbed{Kysely,Knex,Sequelize,Drizzle}AdapterOptions` sketches in `docs/api-surface.md` are read
- **THEN** each contains `loadDataDir?`

### Requirement: pg-sequelize runs Sequelize on pg over PGlite's node-postgres connection
`@hochgi/test-kit-pg-sequelize` SHALL connect both its probed and its
maintenance Sequelize through `pg`'s `Client` over a connection from
`createPgConfig` in `@electric-sql/pglite/node-postgres`, on the adapter's
own PGlite instance. Each client Sequelize builds SHALL get its own
connection, and ending a client SHALL NOT close the PGlite instance.

The package SHALL depend on `pg` at `^8.23.1` in `dependencies`, and SHALL NOT
depend on `@middle-management/pglite-pg-adapter`.

Result values SHALL go through Sequelize's own type parsers, falling back to
`pg.types` for every type Sequelize does not parse itself. That is what
Sequelize does with `pg` in production. With default parsers:

- `BIGINT` (`int8`) returns a string;
- `INTEGER` returns a number;
- `TIMESTAMPTZ` returns a `Date`;
- `TEXT[]` returns an array of strings;
- `NUMERIC` returns a string with the column's scale (`numeric(10,2)` holding
  `12.5` returns `'12.50'`);
- a `TEXT` value made only of digits returns unchanged (`'00123'`);
- `DATE` returns a `'YYYY-MM-DD'` string;
- `INTERVAL` returns an interval object (`'1 day'` has `days` equal to `1`);
- `int4range` returns a Sequelize range array of `{ value, inclusive }`
  bounds;
- `BYTEA` returns a `Buffer`.

A parser that the consumer registers on `pg.types` SHALL apply.

Statements that overlap on the adapter's PGlite instance SHALL each settle
with their own result. This covers statements from the probed Sequelize,
from the maintenance Sequelize (`bootstrap`, `seed`) and from the adapter's
own `reset()`. A call that a rule leaves pending SHALL NOT delay the
maintenance path or `reset()`.

What the probe records SHALL NOT change. Every statement the probed
Sequelize sends through a client's `query` is a call, including:

- `START TRANSACTION;`, `COMMIT;` and `ROLLBACK;`;
- the connect-time `pg_type` range lookup;
- `SHOW SERVER_VERSION`.

Statements from the maintenance Sequelize are still not calls. A raw query
holding several statements SHALL succeed without `bind` (with or without
`replacements`, which Sequelize inlines). Before this change it rejected with
`cannot insert multiple commands into a prepared statement`. With `bind`, it
SHALL reject with that message, as on a real server.

Rung (P15): asked, plus source.
- **Adapter.** `pg.Client` over `createPgConfig(pglite).connection`, with a
  fresh connection per client, because Sequelize's pool ends idle clients and
  builds new ones (asked: the user chose S1 on 2026-12-21; source: the spike
  branch `spike/p15-pg-sequelize-node-postgres`). The adapter it replaces,
  `@middle-management/pglite-pg-adapter` 0.0.4, peers pglite `^0.3.0` and
  never shipped support for anything later (packet).
- **`pg` as a dependency.** `^8.23.1`, the version CI resolves (asked, user,
  2026-12-22). Type parsers live in `pg-types`, which pg ≥ 8.16 pins at
  2.2.0, so a second `pg` copy shares the consumer's registry.
- **Calls unchanged.** A baseline run on 0.3.16 with the old adapter on
  2026-12-22 recorded the same call list as the spike: `START TRANSACTION;`,
  `COMMIT;`, `ROLLBACK;` and both connect-time statements are calls.
- **`BIGINT`.** Returns a string (it was a number). In Sequelize 6.37.8,
  postgres `BIGINT` has no `parse` of its own, so it falls back to
  `pg.types`. The baseline returned `1`/`2`, the spike `'1'`/`'2'`.
- **Other result types.** `NUMERIC`, digit-only `TEXT`, `DATE`, `INTERVAL`,
  ranges and `BYTEA` are listed here and in the README, and pinned by one
  scenario. 2.x coerced every digit-only string to a number
  (`pglite-pg-adapter` 0.0.4 `convertValue`). The 3.0 values were
  re-measured on the built adapter in the phase 4 review.
- **Multi-statement raw queries.** They succeed without `bind`, with or
  without `replacements`, where the baseline rejected with
  `cannot insert multiple commands into a prepared statement`. With `bind`
  they reject with that message. `replacements` and `bind` were verified on
  the built adapter in phases 3 and 4.
- **Overlapping statements.** pglite 0.6.4's node-postgres connection sends
  each protocol message as its own `execProtocolStream`, outside PGlite's
  query lock, so two clients (or a client and `pglite.query`) interleave in
  PGlite's one session. Reproduced in the phase 4 review: two `pg.Client`s
  hang on a concurrent `select 1` / `select 2`, and a client query beside
  `pglite.query` fails with `portal "" does not exist`. 2.x ran each
  statement as one `pglite.query`, which the lock serialises, so
  pg-sequelize now serialises its own clients. `seed` and `reset()` both run
  on the maintenance Sequelize, so each overlap scenario is two clients. The
  scenarios start from a connected probed Sequelize: on a fresh adapter the
  first probed statement waits for its connect-time calls, so nothing
  overlaps (phase 2, round 2).
- **`bind` serialisation.** `pg` serialises `bind` values, as in production.
  It is documented in the README but not pinned by a test, because the
  stored wall time depends on the test process's time zone. Phase 5 measured
  a `Date` bound into `timestamp`: `02:00` in Asia/Jerusalem on 3.0, `00:00`
  on 2.x. `timestamptz` was identical.
- **Reap scenario wait.** 2500 ms, not 1500 ms. sequelize-pool evicts on a
  1000 ms `setTimeout` but compares wall-clock `Date.now()`, so a reap can
  slip to +2000 ms (phase 2).
- **Old workarounds kept.** `PGLITE_SAFE_OPTIONS` and `syncModels`'s
  `showIndex` stub are unchanged. P15 listed both as possibly dead, and
  nothing requested their removal, so proving them dead is deferred.

#### Scenario: pg-sequelize depends on pg, not on pglite-pg-adapter
- **WHEN** `packages/pg-sequelize/package.json` is parsed
- **THEN** `dependencies.pg` is `^8.23.1`, and neither `dependencies` nor `peerDependencies` contains `@middle-management/pglite-pg-adapter`

#### Scenario: BIGINT is a string and INTEGER a number
- **WHEN** a table with a `BIGINT` column holding `2` exists, and the SUT runs `select n, 2::int as i from …` through the probed `adapter` with `QueryTypes.SELECT`
- **THEN** the row is `{ n: '2', i: 2 }`

#### Scenario: TIMESTAMPTZ is a Date and TEXT[] an array
- **WHEN** a row with a `TIMESTAMPTZ` column defaulting to `now()` and a `TEXT[]` column holding `ARRAY['a','b']` is selected through the probed `adapter`
- **THEN** the timestamp value is an instance of `Date`, and the array value equals `['a', 'b']`

#### Scenario: a parser registered on pg.types applies
- **WHEN** the test registers `pg.types.setTypeParser(20, (v) => Number(v))` on the `pg` it imports, and selects the `BIGINT` column through the probed `adapter`
- **THEN** the value is the number `2`; and once the test restores the default `int8` parser, the same select returns `'2'`

#### Scenario: a managed transaction commits, and its control statements are calls
- **WHEN** the SUT runs `adapter.transaction(async (t) => { insert 1; insert 2 })`, each insert passing `{ transaction: t }`
- **THEN** both rows are visible afterwards, and `probe.calls` lists `START TRANSACTION;`, the two inserts and `COMMIT;`, in that order

#### Scenario: a managed transaction that throws rolls back
- **WHEN** the SUT's transaction callback inserts a row and then throws `new Error('boom')`
- **THEN** `adapter.transaction(...)` rejects with `boom`, the row is not visible afterwards, and `probe.calls` includes `ROLLBACK;`

#### Scenario: connect-time calls are unchanged
- **WHEN** a fresh adapter runs its first application statement `select 1` through the probed `adapter`
- **THEN** `probe.calls` holds, in order, a statement starting `WITH ranges AS` (the `pg_type` range lookup), then `SHOW SERVER_VERSION`, then `select 1`

#### Scenario: a query after the pool reaps an idle client succeeds
- **WHEN** the adapter has run one statement, then sits idle for 2500 ms, then runs `select 1::int as one` through the probed `adapter`. The pool's `idle` is 1000 ms, and the pool evicts on a 1000 ms timer checked against wall-clock time, so a reap is only certain after 2000 ms
- **THEN** the query resolves to `[{ one: 1 }]`

#### Scenario: the maintenance Sequelize parses BIGINT as a string too
- **WHEN** a `BIGINT` column holding `2` is read through the maintenance path (`bootstrap`'s Sequelize, or `seed`'s)
- **THEN** the value is `'2'`

#### Scenario: a raw multi-statement query without replacements succeeds
- **WHEN** the SUT runs `adapter.query('select 1; select 2')` through the probed `adapter`
- **THEN** the promise resolves, not rejects

#### Scenario: a raw multi-statement query with replacements succeeds
- **WHEN** the SUT runs `adapter.query('select :a::int as a; select 2', { replacements: { a: 1 } })` through the probed `adapter`
- **THEN** the promise resolves, not rejects

#### Scenario: a raw multi-statement query with bind rejects
- **WHEN** the SUT runs `adapter.query('select $1::int as a; select 2', { bind: [1] })` through the probed `adapter`
- **THEN** the promise rejects with an error whose message contains `cannot insert multiple commands into a prepared statement`

#### Scenario: other result types parse as pg parses them
- **WHEN** a row holding `numeric(10,2)` `12.5`, `text` `'00123'`, `date` `'2024-01-02'`, `interval` `'1 day'`, `int4range` `'[1,5)'` and `bytea` `'\x0102'` is selected through the probed `adapter` with `QueryTypes.SELECT`
- **THEN** the values are `'12.50'`, `'00123'`, `'2024-01-02'`, an object whose `days` is `1`, `[{ value: 1, inclusive: true }, { value: 5, inclusive: false }]`, and a `Buffer` equal to bytes `[1, 2]`

#### Scenario: a probed query and a seed that overlap both settle
- **WHEN** on an adapter whose probed Sequelize has already run a statement, the SUT starts `select count(*)::int as n from ledger` through the probed `adapter` and, before it settles, the test calls `seed('ledger', [{ id: 1 }])`
- **THEN** both settle within 5 s (the test fails, not hangs, past that), the select resolves to one row whose `n` is `0` or `1`, and `ledger` then holds id `1`

#### Scenario: overlapping parameterised queries keep their own results
- **WHEN** on an adapter whose probed Sequelize has already run a statement, 20 rounds each run, at once, a probed `select $1::int as x` with `bind: [k]` and `seed('ledger', [{ id: k }])`, for `k` from 1 to 20
- **THEN** every round settles within 5 s, every select resolves to `[{ x: k }]` for its own `k`, and `ledger` then holds ids 1 to 20

#### Scenario: a probed query and reset() that overlap both settle
- **WHEN** on an adapter whose probed Sequelize has already run a statement, the SUT starts `select $1::int as x` with `bind: [1]` through the probed `adapter` and, before it settles, the test calls `reset()`
- **THEN** both settle within 5 s, and the select resolves to `[{ x: 1 }]`

#### Scenario: a pending call does not block seed
- **WHEN** on an adapter whose probed Sequelize has already run a statement, a rule leaves the SUT's probed `select 1::int as one` pending, and the test then calls `seed('ledger', [{ id: 1 }])`
- **THEN** `seed` resolves while the call is still pending; once the test forwards the pending call, the select resolves to `[{ one: 1 }]`

### Requirement: The family READMEs state the PGlite and Postgres versions
Each of `packages/pglite-driver/README.md`, `packages/pg-drizzle/README.md`,
`packages/pg-kysely/README.md`, `packages/pg-knex/README.md` and
`packages/pg-sequelize/README.md` SHALL state that the package runs
`@electric-sql/pglite` `^0.6.3`, that this is PostgreSQL 19, and that a
`loadDataDir` snapshot must be rebuilt whenever the pglite version changes.

`packages/pglite-driver/README.md` SHALL carry an "Upgrading to 3.0" section
listing:

1. PostgreSQL 17.5 → 19.0;
2. the default database moving from `template1` to `postgres`;
3. snapshots dumped by pglite 0.3 must be rebuilt, and an unloadable data
   directory now rejects with the version hint;
4. extension objects outside `@electric-sql/pglite/contrib/*` now come
   from separate npm packages;
5. a transaction callback that swallows a failed statement now rejects with
   `Transaction was rolled back instead of committed`;
6. `close()` waits for an open transaction.

The four pg-* READMEs SHALL link to that section.

`packages/pg-drizzle/README.md` SHALL state, where it describes a timeout
raced outside the transaction, that `rig.close()` rejects the calls held inside
a transaction (naming the error message), so the transaction rolls back and
close completes; that a call held outside a transaction stays unsettled;
and that a SUT promise nothing handles then surfaces as an unhandled
rejection.

`packages/pg-drizzle/README.md`'s Install section SHALL give the pglite peer
as `^0.6.3`.

`packages/pg-sequelize/README.md` SHALL:

- describe the connection path as Sequelize → `pg` `Client` → PGlite's
  `@electric-sql/pglite/node-postgres` connection;
- not mention `pglite-pg-adapter`;
- state that `BIGINT` values come back as strings, as `pg` returns them,
  with `pg.types.setTypeParser(20, …)` as the way to change that;
- list the other result-type changes from 2.x: `NUMERIC`, digit-only
  `TEXT`, `DATE`, `INTERVAL`, ranges and `BYTEA`;
- state that `bind` values are serialised by `pg`, so a `Date` bound into a
  `timestamp` column is written in local time;
- state that raw multi-statement queries work without `bind`, and reject
  with `bind`.

Rung (P15): requested (P15 mitigation 1), plus source.
- **Where.** All five READMEs state the versions. The upgrade notes live
  once, in pglite-driver's README, and the four pg-* READMEs link there.
- **pglite 0.6's transaction changes.** A swallowed failure now rejects, and
  `close()` waits for an open transaction. Both are documented as breaking,
  in the driver's upgrade notes and in pg-drizzle's README. Phase 5 measured
  them on 0.6.4 against 0.3.16 through pg-drizzle, and re-checked them on
  bare PGlite 0.6.4 (packet §3). Only pg-drizzle works around the close
  wait; see "Lifecycle" in `pg-drizzle.md`.
- **`bind` in local time.** Stated in the README rather than tested; see the
  pg-sequelize requirement's Rung.

#### Scenario: every family README states the versions
- **WHEN** each of the five READMEs is read
- **THEN** it contains `^0.6.3` and `PostgreSQL 19`

#### Scenario: pglite-driver's README carries the upgrade notes
- **WHEN** `packages/pglite-driver/README.md` is read
- **THEN** it has a heading containing `Upgrading to 3.0`, and that section mentions `template1`, `postgres`, `loadDataDir` and `contrib`

#### Scenario: the upgrade notes name both engines
- **WHEN** the "Upgrading to 3.0" section of `packages/pglite-driver/README.md` is read
- **THEN** it contains `17.5` and `19.0`

#### Scenario: the upgrade notes name the transaction changes
- **WHEN** the "Upgrading to 3.0" section of `packages/pglite-driver/README.md` is read
- **THEN** it contains `rolled back instead of committed` and `close()`

#### Scenario: pg-drizzle's README says rig.close() rejects pending calls
- **WHEN** `packages/pg-drizzle/README.md` is read
- **THEN** its "one transaction at a time" section contains `rig.close()` and `closed while this call was pending`

#### Scenario: the four pg-* READMEs link to the upgrade notes
- **WHEN** each pg-* README is read
- **THEN** it contains a link whose target includes `pglite-driver/README.md`

#### Scenario: pg-drizzle's Install names the 0.6 peer
- **WHEN** the Install section of `packages/pg-drizzle/README.md` is read
- **THEN** it names `@electric-sql/pglite` with `^0.6.3`, and the README does not contain `^0.3.2`

#### Scenario: pg-sequelize's README describes the node-postgres path
- **WHEN** `packages/pg-sequelize/README.md` is read
- **THEN** it contains `@electric-sql/pglite/node-postgres`, `setTypeParser`, `BIGINT` and `multi-statement`, and does not contain `pglite-pg-adapter`

#### Scenario: pg-sequelize's README lists the other result-type changes
- **WHEN** `packages/pg-sequelize/README.md` is read
- **THEN** it contains `NUMERIC`, `DATE`, `INTERVAL`, `BYTEA` and `00123`, and its "Changes from 2.x" section contains `bind` and `local time`

## Flow

Starting from a snapshot (GH-30):

```mermaid
sequenceDiagram
    participant T as Test file (module scope)
    participant F as createProbed*Adapter
    participant H as createPgliteHandle
    participant P as PGlite
    T->>P: new PGlite() #59; migrate / DDL #59; dumpDataDir('none')
    P-->>T: Blob (cached per file)
    T->>F: { loadDataDir: blob, extensions?, bootstrap, ... }
    F->>H: { extensions, loadDataDir }
    H->>P: new PGlite({ extensions?, loadDataDir? }) #59; waitReady
    F->>P: bootstrap (unprobed, idempotent over snapshot)
    Note over F,P: SUT statements are probed calls as before
    T->>F: rig.reset()
    F->>P: DROP public user tables #59; bootstrap again
```

`createPgliteHandle` with `loadDataDir` (P15): `new PGlite({ loadDataDir })`,
then `await waitReady`. If either fails, it rejects with
`Error('… @electric-sql/pglite <version> … same PGlite version …', { cause })`,
and the pg-* factory rejects before any bootstrap.

pg-sequelize on PGlite 0.6 (P15):

```mermaid
sequenceDiagram
    participant SUT
    participant S as Sequelize (probed)
    participant C as ProbedClient (pg.Client)
    participant R as Probe root
    participant N as node-postgres connection (createPgConfig)
    participant P as PGlite 0.6 (PostgreSQL 19)
    Note over S,C: Sequelize's pool builds a client #59; it gets a fresh N on the same P
    SUT->>S: adapter.query(sql) / transaction(...)
    S->>C: query(sql, values?, callback)
    C->>R: recordCall({ sql, parameters })
    R-->>C: forward (default rule)
    Note over C,P: a forwarded statement holds PGlite's exclusive lock until it settles #59; seed, reset and the other client wait
    C->>N: pg protocol messages (parse/bind/execute, or simple query)
    N->>P: execProtocolStream(message)
    P-->>N: backend messages
    N-->>C: rows (text), parsed by Sequelize parsers, then pg.types
    C-->>S: result
    S-->>SUT: rows (BIGINT as string)
```

## Decisions (rung recorded)

The rows below are GH-30's. P15's decisions are in the Rung paragraph of the
requirement each one shaped, here and in `core-public-api.md`, `pg-drizzle.md`
and `docs-truth.md`. The full P15 table is in the archived delta.

| Decision | Outcome | Rung |
| --- | --- | --- |
| Feature shape | Pass-through only; kit does not build, cache or own snapshots | Requested (issue) |
| Driver option type | `PGliteOptions['loadDataDir']` in the driver; `Blob \| File` spelled out in adapters (they already depend on `@electric-sql/pglite`; pg-drizzle as a peer) | Requested (issue) |
| Absent option | No `loadDataDir` key reaches `new PGlite` when it is `undefined`; behaviour unchanged | Requested (issue) |
| `bootstrap` still required and still runs after load | Yes, for drizzle / kysely / knex; pg-sequelize keeps `bootstrap` optional and runs `preBootstrap` / `models` sync / `bootstrap` as today | Requested (issue) + source (pg-sequelize factory) |
| `reset()` on a loaded adapter | Drop user tables + re-bootstrap; never restores the snapshot | Requested (issue) + source (`truncateAllUserTables`, pg-sequelize `dropAllUserTables`) |
| Recipe migration journal | `migrationsSchema: 'public'` in snapshot builder and `bootstrap`, so `reset()` drops the journal and `migrate()` rebuilds | Asked (user chose default); verified by experiment on PGlite 0.3.16 + drizzle-orm (default `drizzle` schema leaves `public` empty after reset; `public` journal rebuilds) |
| Driver range in pg-* | `^2.1.0` (MODIFIED core-public-api sibling-range rule); `^2.0.0` would admit 2.0.1, which drops `loadDataDir` | Requested (issue: "depending on the new driver minor") + phase 3 finding |
| Recipe end-to-end test | One-migration Drizzle fixture under `packages/pg-drizzle/test` | Asked (user chose default) |
| Sibling READMEs | Short ORM-neutral section + link to pg-drizzle recipe | Asked (user chose default) |
| Journal/reset finding | Documented (issue option (a)); no `reset()` behaviour change | Requested (issue) |
| One Blob, many instances | Supported; each instance gets its own copy | Source (experiment: insert in A not visible in B) |
| pg-sequelize "exactly one call" | Relaxed to "only call on `widgets`"; Sequelize's connect-time `pg_type` / `SHOW SERVER_VERSION` calls are current behaviour, unrelated to the load | Source (phase 2 observation on an empty database) |
| ci-gate `duration.ts` Stryker smoke budget | 180 s → 300 s (sibling `sql` runner test's budget). Core mutation runs every package test and 12 static mutants re-run the suite; main was already at 169 s on Node 22 and the 22 new PGlite tests tipped it over in CI. hochgi/test-kit#64 (P15) raised it to 600 s: pglite 0.6's slower boots and the P15 tests took the run from 167-173 s on main past 300 s on CI runners | Source (CI run 46941671411 + local profile: 40 s → 56 s) + sibling precedent |
| Scenarios that would pass without the feature | Each test first asserts the snapshot was really loaded (marker row; recipe builder inserts `'from-snapshot'` after `migrate()`) | Mechanism (phase 2) |

Doc/code discrepancy noted: the issue says "Without `loadDataDir`, behaviour
is unchanged (existing tests)", but `packages/pglite-driver` has no `test/`
directory before GH-30 (`vitest run --passWithNoTests`). The driver's
default-path scenario was therefore a new test, not an existing one.

## Out of scope (deferred)

| Item | Consequence of deferring |
| --- | --- |
| Kit-owned snapshot building / caching helper | Consumers write the ~10-line builder themselves (recipe provided) |
| `reset()` restoring the snapshot instead of dropping tables | `reset()` between tests on one instance still pays `bootstrap`; per-test fresh adapters from a snapshot are the fast path |
| `reset()` dropping extra schemas (issue option (b)) | Consumers using Drizzle's default journal schema must follow the documented remedy |
| Forwarding any other `PGliteOptions` | Only `extensions` and `loadDataDir` reach PGlite |
| Adopting the snapshot in `examples/pg-drizzle-rls` | The example keeps booting a fresh PGlite per test |
| Performance assertions | Speed-up is not asserted in CI; it is the issue's measured motivation |
| docs-truth guard "docs must not claim pglite-driver has a `test/` directory" | Still passes but is stale (the directory exists); see Known gaps |
| `pretest` build for `pglite-driver` | Its new tests import the package name, which resolves to `dist/`; a per-package `npm test` without `npm run build` tests stale code. Adding `pretest` contradicts `docs-truth.md` ("`pretest` (except pglite-driver)"), so it needs its own spec change (follow-up) |
| `ci-gate.md` "pglite-driver is not mutation-scored because it has no tests" | Stale; see Known gaps |
| Validating `loadDataDir` before PGlite starts | The kit runs no check of its own. On pglite 0.6 a `Blob` that is not a data directory PGlite can start from (an empty `Blob`, a pglite 0.3 dump) fails PGlite's startup, so `createPgliteHandle` rejects with the version hint instead of starting an empty database (P15, verified on 0.6.3). Under 0.3.16 such a `Blob` started an empty database and lost the speed-up silently. A random-bytes `Blob` and a snapshot with missing extensions are still not caught; see the two P15 rows below |
| pglite as a peer of every package | A consumer whose own pglite is outside `^0.6.3` gets a second copy. The failure modes are loud (a snapshot throws, a `PGlite` type mismatch fails to compile) |
| A pglite range across several minors (choosing the Postgres major) | Every consumer runs PostgreSQL 19. npm `overrides` is an unsupported escape hatch |
| Removing `PGLITE_SAFE_OPTIONS` or the `showIndex` stub | Both stay, possibly dead code |
| A random-bytes `Blob` crashing PGlite 0.6.3 with an uncaught zlib error | A corrupt, non-empty snapshot can kill the test worker, not just reject. This is PGlite's bug, worth reporting upstream |
| Detecting an extension mismatch at load | A snapshot whose extensions are missing at load starts normally (verified); the failure surfaces at first use |
| Startup cost (median ~230 ms → ~330 ms per instance) | No performance assertion. The pglite projects already allow 60 s per test and hook |
| A `pg` floor below `^8.23.1` | Consumers on an older `pg` get a nested copy, which still shares `pg-types` |
| A CI matrix across `pg` or pglite versions | Only the lockfile versions are exercised |
| `pgliteTypes` and the rest of pg-kysely's surface | Unchanged |
| Sequelize v7 | Unchanged: `dialectModule` is still the seam |
| A `bind` value `pg` cannot serialise (circular object, throwing `toPostgres`) | That statement rejects as in production, and the next statement on the adapter rejects with `invalid message format`: pglite 0.6.4's protocol serialiser writes `bind`'s first fields into a buffer it shares across messages before converting values, and pg's `close` + `sync` recovery uses another buffer. 2.x converted values inside `pglite.query`, before any message. Documented in the README's Known limitations; pre-converting values in pg-sequelize, and reporting upstream, are follow-ups |
| Reporting the node-postgres cross-connection interleave to pglite upstream | pg-sequelize serialises its own clients; another consumer of `createPgConfig` with two connections on one PGlite still hangs |
| Statements of one Sequelize transaction interleaving with the other Sequelize's statements on PGlite's one session | Unchanged from 2.x: PGlite has one session, so a maintenance statement that runs between a probed transaction's statements runs inside that transaction |

## Acceptance mapping

1. `packages/pglite-driver/test/integration/load-data-dir.test.ts` (new directory) — the five
   pglite-driver scenarios, asserting at `createPgliteHandle`'s returned
   handle (`maintenance.execute`, `truncateAllUserTables`, `pglite.closed`).
2. `packages/pg-drizzle/test/integration/*.test.ts`,
   `packages/pg-kysely/test/integration/*.test.ts`,
   `packages/pg-knex/test/integration/*.test.ts`,
   `packages/pg-sequelize/test/integration/*.test.ts` — the four
   "pg-* adapters forward loadDataDir" scenarios each, asserting at the
   probed `adapter` promise, `probe.calls`, the bootstrap's invocation count,
   and the unprobed maintenance path.
3. `packages/pg-drizzle/test/integration/*.test.ts` plus a fixture
   migrations folder under `packages/pg-drizzle/test` — "the recipe survives
   reset end-to-end".
4. `test/docs-truth/docs-truth.test.ts` — `loadDataDir?` in every pg factory
   option sketch in `docs/api-surface.md` (new scenario plus the modified
   knex / sequelize / drizzle checks).
5. `packages/*/package.json` — the five versions and the `^2.1.0` driver
   dependency ranges (no new test; reviewed in phase 4).
6. `packages/core/test/unit/package-graph.test.ts` (P15) — the five "The
   PGlite family resolves one pglite 0.6 copy" scenarios (the family's
   manifests, pg-drizzle's peer pairing, the example's pg-drizzle range,
   pg-kysely's dialect, the root `package.json` and `package-lock.json`) and
   "pg-sequelize depends on pg, not on pglite-pg-adapter". It asserts on
   parsed JSON only. The family-major and sibling-range scenarios in the same
   file are mapped in `core-public-api.md`.
7. `packages/pglite-driver/test/integration/engine.test.ts` and
   `load-data-dir.test.ts` (P15) — "the engine is PostgreSQL 19 on database
   postgres", "an unloadable data directory rejects with the version hint"
   and "without loadDataDir a startup failure is not wrapped". "With no
   options at all a startup failure is not wrapped" and "an unknown pglite
   version still yields the hint" are in
   `packages/pglite-driver/test/unit/startup-failure.test.ts`, which replaces
   `@electric-sql/pglite` or `node:module` (`vi.mock`). These assert on the
   handle's `maintenance.execute` and on the rejection (`message`, `cause`).
   The expected version is read from the installed
   `@electric-sql/pglite/package.json` by the test.
8. `packages/pg-{drizzle,kysely,knex,sequelize}/test/integration/load-data-dir.test.ts`
   (P15) — "each pg-* factory surfaces the hint without bootstrapping",
   asserting on the factory's rejection and the bootstrap counter.
9. `packages/pg-sequelize/test/integration/node-postgres.test.ts` (P15) — the
   sixteen behaviour scenarios of the pg-sequelize requirement (the manifest
   scenario is item 6). It asserts on the probed `adapter`'s results, on
   `seed` and `reset()` settling, and on `probe.calls`. The four overlap
   scenarios race each settle against a 5 s bound, so a regression fails
   rather than hangs. Also, in
   `packages/pg-sequelize/test/integration/probe.test.ts`, "filters by JSONB
   text extraction with integer cast" expects `customer_id` to be `'2'`
   (`BIGINT`).
10. `test/docs-truth/docs-truth.test.ts` (P15) — the nine scenarios of "The
    family READMEs state the PGlite and Postgres versions". The APPENDIX
    scenario is mapped in `docs-truth.md`.

## Known gaps

- `docs-truth.md` still requires that docs not claim `packages/pglite-driver`
  has a `test/` directory, and `ci-gate.md` still says pglite-driver is not
  mutation-scored because it has no tests. Both predate GH-30, which added
  `packages/pglite-driver/test/`. The guard passes because no doc makes the
  claim; updating these needs a test change of its own.
- `packages/pglite-driver` has no `pretest` build (`docs-truth.md`:
  "`pretest` (except pglite-driver)"), so a per-package `npm test` without a
  prior `npm run build` runs its tests against a stale `dist/`.

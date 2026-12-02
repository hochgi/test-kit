# GH-30 pglite-driver + pg-*: start a PGlite from a snapshot (`loadDataDir` pass-through)

Applies to: docs/internal/spec/pg-drizzle.md
Also creates: docs/internal/spec/pglite-driver.md (new capability file, created
on fold from the `pglite-driver` and `pg-* family` requirements below)
Also modifies: docs/internal/spec/docs-truth.md,
docs/internal/spec/core-public-api.md
Packet: none (run started from the issue)
Ticket: https://github.com/hochgi/test-kit/issues/30

**Semver.** Minor, five packages. The surface only widens: one new optional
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

## ADDED Requirements

### Requirement: pglite-driver accepts a data directory to start from
`CreatePgliteHandleOptions` SHALL gain
`readonly loadDataDir?: PGliteOptions['loadDataDir']` (that is,
`Blob | File`), documented next to `extensions`. `createPgliteHandle` SHALL
construct its PGlite with that data directory when `loadDataDir` is given,
so the handle's `pglite`, `maintenance`, `notifications` and
`truncateAllUserTables()` all operate on the loaded state. When
`loadDataDir` is `undefined`, the handle SHALL behave exactly as before this
change (an empty database).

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

### Requirement: pg-* adapters forward loadDataDir
`CreateProbedDrizzleAdapterOptions`, `CreateProbedKyselyAdapterOptions`,
`CreateProbedKnexAdapterOptions` and `CreateProbedSequelizeAdapterOptions`
SHALL each gain `readonly loadDataDir?: Blob | File`, documented next to
`extensions`, and each factory SHALL pass it to `createPgliteHandle`
together with `extensions`. Everything that today follows construction
SHALL still follow it, now over the loaded state:

- pg-drizzle, pg-kysely, pg-knex: `bootstrap` runs once at construction,
  after the load, and again after every `reset()`.
- pg-sequelize: `preBootstrap`, `models` sync (`sync({ force: false })`)
  and `bootstrap`, each when configured, run at construction after the load
  and again after every `reset()`.

`reset()` SHALL keep its current semantics on a loaded adapter: drop every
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

### Requirement: The Drizzle migration journal and reset are documented
`packages/pg-drizzle/README.md` SHALL state, next to the existing "`bootstrap`
must be re-runnable from an empty `public` schema" text, that Drizzle's
migrator keeps its journal in the `drizzle` schema by default, which
`reset()` does not drop, so after `reset()` a `migrate()` bootstrap sees
every migration as applied and creates nothing. It SHALL give the two
remedies: pass `migrationsSchema: 'public'` (the journal is then dropped
with the tables), or drop the journal schema inside `bootstrap`.

#### Scenario: the recipe survives reset end-to-end
- **WHEN**, using a one-migration Drizzle fixture under `packages/pg-drizzle/test`, a snapshot is built with `migrate(…, { migrationsFolder, migrationsSchema: 'public' })`, the adapter is created with `loadDataDir: snapshot` and a `bootstrap` running that same `migrate()`, the test seeds a row, and `rig.reset()` is awaited
- **THEN** the migrated table exists after construction and again after `reset()`, and after `reset()` a select through the probed `adapter` returns no rows

## MODIFIED Requirements

### Requirement: Package and factory shape
The repository SHALL contain a published package
`@hochgi/test-kit-pg-drizzle` at `packages/pg-drizzle/`, on major `2`, that
exports `createProbedDrizzleAdapter`, the types
`CreateProbedDrizzleAdapterOptions<TSchema>` and
`ProbedDrizzleAdapter<TSchema>`, and re-exports `QueryCall`,
`QueryPendingCall`, `QueryProbe` and `SqlDriver` from
`@hochgi/test-kit-sql` (as `pg-kysely` does).

`createProbedDrizzleAdapter(options)` SHALL accept
`{ harness, schema?, bootstrap, role?, extensions?, loadDataDir?, defaultTimeout? }`
where `bootstrap: (db: PgliteDatabase<TSchema>) => Promise<void>` and
`loadDataDir: Blob | File`, and resolve to a
`ProbedAdapterWithLifecycle<PgliteDatabase<TSchema>, QueryProbe>` that also
carries `seed(table, rows)`, `pglite: PgliteHandle` and
`notifications: PgliteHandle['notifications']`. When `schema` is given, the
`adapter` SHALL support Drizzle's relational `db.query.<table>` API for it.

`drizzle-orm` SHALL be a peer dependency ranged `>=0.30.6 <1`, and
`@electric-sql/pglite` a peer dependency ranged `^0.3.2`. `@hochgi/test-kit`
SHALL be a peer at `^2.0.0`; `@hochgi/test-kit-sql` SHALL be a dependency at
`^2.0.0` and `@hochgi/test-kit-pglite-driver` a dependency at `^2.1.0`.

#### Scenario: factory resolves to the documented handle
- **WHEN** `createProbedDrizzleAdapter({ harness: rig, bootstrap })` is awaited
- **THEN** the result has `adapter`, `probe` (with `sql`, `filter`, `calls`,
  `expect`), `seed`, `reset`, `close`, `pglite` and `notifications`, and
  `notifications` is the same object as `pglite.notifications`

### Requirement: Lifecycle
`reset()` SHALL drop all user tables in the `public` schema then re-run
`bootstrap`, whether or not the adapter was created with `loadDataDir`
(it never restores the snapshot). `close()` SHALL dispose the PGlite handle.
When `bootstrap` throws during construction, the factory SHALL dispose the
handle and reject with the bootstrap error.

#### Scenario: reset empties tables and re-bootstraps
- **WHEN** rows are seeded and `rig.reset()` is awaited
- **THEN** the table exists and an application select returns no rows

#### Scenario: close releases PGlite
- **WHEN** `close()` is awaited
- **THEN** `pglite.pglite.closed` is `true`

#### Scenario: bootstrap failure disposes and rethrows
- **WHEN** `bootstrap` captures the PGlite instance it is handed (`db.$client`) and then rejects with `Error('boom')`
- **THEN** `createProbedDrizzleAdapter` rejects with that error, and the captured instance's `closed` is `true`

### Requirement: pg factory types in api-surface match source (docs-truth.md)
`docs/api-surface.md` SHALL document the pg-* factory option and handle
types as declared in `packages/pg-kysely/src/factory.ts`,
`packages/pg-knex/src/factory.ts`,
`packages/pg-sequelize/src/factory.ts`, and
`packages/pg-drizzle/src/factory.ts`.

#### Scenario: knex factory options include extensions, loadDataDir and knexConfig
- **WHEN** `CreateProbedKnexAdapterOptions` is documented in
  `docs/api-surface.md`
- **THEN** it includes optional `extensions`, `loadDataDir` and `knexConfig`

#### Scenario: sequelize factory options match source
- **WHEN** `CreateProbedSequelizeAdapterOptions` and
  `ProbedSequelizeAdapter` are documented in `docs/api-surface.md`
- **THEN** `bootstrap` is optional; `preBootstrap`, `models`,
  `SequelizeClass`, `extensions`, `loadDataDir`, and `sequelizeOptions` are
  documented; and `seed` is
  `seed(table: string, rows: ReadonlyArray<Record<string, unknown>>)`

#### Scenario: kysely handle documents pglite and notifications
- **WHEN** `ProbedKyselyAdapter` is documented in `docs/api-surface.md`
- **THEN** it includes `pglite` and `notifications`

(The existing drizzle-options test, which checks the documented field list
against `packages/pg-drizzle/src/factory.ts`, SHALL include `loadDataDir?`.)

### Requirement: Core is a peer dependency of every sibling that needs it (core-public-api.md)
Only the "Sibling-to-sibling" paragraph changes; the rest of the requirement
and its two scenarios stay as they are. New paragraph:

Sibling-to-sibling workspace dependencies (`@hochgi/test-kit-sql`,
`@hochgi/test-kit-pglite-driver`) SHALL be caret ranges on major 2, floored
at the lowest minor whose surface the dependent package uses, and SHALL
remain in `dependencies`. Today that is `@hochgi/test-kit-sql` at `^2.0.0`
and `@hochgi/test-kit-pglite-driver` at `^2.1.0` (the four pg-* packages
forward `loadDataDir`, which 2.0.x silently ignores). They are safe in
`dependencies` because core is a peer of `sql`, so no nested core can appear
beneath it.

#### Scenario: internal sibling ranges are floored at the minor in use
- **WHEN** each `packages/*/package.json` is parsed
- **THEN** every `@hochgi/test-kit-sql` range is `^2.0.0`, every `@hochgi/test-kit-pglite-driver` range is `^2.1.0`, and neither appears in `peerDependencies`

## REMOVED Requirements

n/a

## Flow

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

## Decisions (rung recorded)

| Decision | Outcome | Rung |
| --- | --- | --- |
| Feature shape | Pass-through only; kit does not build, cache or own snapshots | Requested (issue) |
| Driver option type | `PGliteOptions['loadDataDir']` in the driver; `Blob \| File` spelled out in adapters (they already peer on `@electric-sql/pglite`) | Requested (issue) |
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
| ci-gate `duration.ts` Stryker smoke budget | 180 s → 300 s (sibling `sql` runner test's budget). Core mutation runs every package test and 12 static mutants re-run the suite; main was already at 169 s on Node 22 and the 22 new PGlite tests tipped it over in CI | Source (CI run 46941671411 + local profile: 40 s → 56 s) + sibling precedent |
| Scenarios that would pass without the feature | Each test first asserts the snapshot was really loaded (marker row; recipe builder inserts `'from-snapshot'` after `migrate()`) | Mechanism (phase 2) |

Doc/code discrepancy noted: the issue says "Without `loadDataDir`, behaviour
is unchanged (existing tests)", but `packages/pglite-driver` has no `test/`
directory today (`vitest run --passWithNoTests`). The driver's default-path
scenario above is therefore a new test, not an existing one.

## Out of scope (deferred)

| Item | Consequence of deferring |
| --- | --- |
| Kit-owned snapshot building / caching helper | Consumers write the ~10-line builder themselves (recipe provided) |
| `reset()` restoring the snapshot instead of dropping tables | `reset()` between tests on one instance still pays `bootstrap`; per-test fresh adapters from a snapshot are the fast path |
| `reset()` dropping extra schemas (issue option (b)) | Consumers using Drizzle's default journal schema must follow the documented remedy |
| Forwarding any other `PGliteOptions` | Only `extensions` and `loadDataDir` reach PGlite |
| Adopting the snapshot in `examples/pg-drizzle-rls` | The example keeps booting a fresh PGlite per test |
| Performance assertions | Speed-up is not asserted in CI; it is the issue's measured motivation |
| docs-truth guard "docs must not claim pglite-driver has a `test/` directory" | Still passes but is now stale (the directory exists); revisit when this delta is folded |
| `pretest` build for `pglite-driver` | Its new tests import the package name, which resolves to `dist/`; a per-package `npm test` without `npm run build` tests stale code. Adding `pretest` contradicts `docs-truth.md` ("`pretest` (except pglite-driver)"), so it needs its own spec change (follow-up) |
| `ci-gate.md` "pglite-driver is not mutation-scored because it has no tests" | Now stale; revisit at fold |
| Validating `loadDataDir` | PGlite 0.3.16 accepts a non-datadir `Blob` and starts an empty database (verified); an idempotent `bootstrap` then builds it from scratch, so tests stay correct but lose the speed-up silently |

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

# P15 pg-*: move `@electric-sql/pglite` from `^0.3.2` to `^0.6.3`

Applies to: docs/internal/spec/pglite-driver.md (the PGlite family file; on
fold, retitle it "pglite-driver and the pg-* family")
Also modifies: docs/internal/spec/core-public-api.md,
docs/internal/spec/pg-drizzle.md, docs/internal/spec/docs-truth.md. Each
requirement below names its target file when it is not `pglite-driver.md`.
Packet: docs/internal/packets/P15-pglite-0.6.md
Ticket: Dependabot PRs #27 (closed) and #44 (hochgi/test-kit). This change
supersedes both.

**Semver.** Major, five packages. Core and the other eight packages do not
move.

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

## ADDED Requirements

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

#### Scenario: the engine is PostgreSQL 19 on database postgres
- **WHEN** `createPgliteHandle()` is awaited and `maintenance.execute("select current_setting('server_version_num')::int / 10000 as major, current_database() as db")` runs
- **THEN** it returns `{ rows: [{ major: 19, db: 'postgres' }] }`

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

### Requirement: APPENDIX names pg-sequelize's adapter correctly (docs-truth.md)
`APPENDIX.md` SHALL describe the chosen Sequelize path as `pg` over
`@electric-sql/pglite/node-postgres` through `dialectModule`, and SHALL NOT
contain `pglite-pg-adapter`.

#### Scenario: APPENDIX names the node-postgres path
- **WHEN** `APPENDIX.md` is read
- **THEN** it contains `@electric-sql/pglite/node-postgres` and does not contain `pglite-pg-adapter`

### Requirement: Every workspace package is on its family's major (core-public-api.md)
The five PGlite-family packages (`pglite-driver`, `pg-drizzle`, `pg-kysely`,
`pg-knex` and `pg-sequelize`) SHALL declare a version on major `3`. The
other nine workspace packages under `packages/` SHALL declare a version on
major `2`. No package SHALL be on `1.x`. The requirement is the **major
digit**, not an exact patch.

Each package bumps its own patch in the PR that changes it, so manifests
drift apart within a major. The PGlite family moved to 3 together (P15)
because pglite 0.6 changes the database engine and the public `PGlite` type
for all five at once. Core stays on 2: any 2.x still satisfies the `^2.0.0`
peer range every sibling declares, the pg-* packages included.

**Do not pin an exact version string in a spec or a test.** CI moves the
patch out from under it, and main goes red on the next merge.

#### Scenario: manifests are on their family's major
- **WHEN** every `packages/*/package.json` is parsed
- **THEN** there are 14, each `version` is a valid `x.y.z`, the five PGlite-family packages are on major `3`, the other nine are on major `2`, and none is on `1.x`

## MODIFIED Requirements

### Requirement: Core is a peer dependency of every sibling that needs it (core-public-api.md)
Every package under `packages/` that requires `@hochgi/test-kit` SHALL declare
it in `peerDependencies`, floored at the lowest minor whose surface the package
or its documented usage needs, and SHALL NOT declare it in `dependencies`.
Today that is `^2.1.0` for `s3` (its README attaches `serveS3`, which needs
2.1's `attach`) and `^2.0.0` for the other 11. Rung (GH-33): user decision;
the floor rule follows the sibling-range precedent below.

This applies to the 12 packages that consume core: `bull`, `kafka`, `mock`,
`mysql`, `pg-drizzle`, `pg-knex`, `pg-kysely`, `pg-sequelize`, `redis`, `s3`,
`sql`, `sqs`.
`pglite-driver` does not consume core and SHALL NOT gain a dependency on it.

Sibling-to-sibling workspace dependencies (`@hochgi/test-kit-sql`,
`@hochgi/test-kit-pglite-driver`) SHALL be caret ranges on the sibling's
current major, floored at the lowest minor whose surface the dependent package
uses, and SHALL remain in `dependencies`. Today that is `@hochgi/test-kit-sql`
at `^2.0.0`, and `@hochgi/test-kit-pglite-driver` at `^3.0.0` (P15: the
driver's major moved with pglite 0.6; the four pg-* packages need its
pglite 0.6 handle). They are safe in `dependencies` because core is a peer of
`sql`, so no nested core can appear beneath it.

`examples/grpc-client` and `examples/pg-drizzle-rls` are private workspace
**consumers**, not plugins, and each
correctly keeps `@hochgi/test-kit` in `dependencies` at `^2.0.0`.

**Why peer, not dependency.** A plugin family that must share one core instance
is the textbook peer case. With core in `dependencies` at `^1.x`, a consumer
taking core 2.x got *two* copies installed — 2.x at top level and a nested 1.x
under each sibling — with no npm error, because `^1.x` was satisfied by the
nested copy. Two Rig implementations in one process share no probe registry, so a
`Rig` handed to a sibling factory bound to the other copy fails silently.

#### Scenario: core is a peer, never a direct dependency
- **WHEN** each `packages/*/package.json` is parsed
- **THEN** no `dependencies` map contains `@hochgi/test-kit`, `packages/s3`
  has `peerDependencies["@hochgi/test-kit"]` equal to `^2.1.0`, and each of
  the other 11 consuming packages has it equal to `^2.0.0`

#### Scenario: the workspace copy is still linked after a clean install
- **WHEN** `node_modules` is removed and `npm install` is run from the repo root
- **THEN** no nested `packages/*/node_modules/@hochgi/test-kit` is
  materialized; every consumer resolves through the root symlink into
  `packages/core`

#### Scenario: internal sibling ranges are floored at the minor in use
- **WHEN** each `packages/*/package.json` is parsed
- **THEN** every `@hochgi/test-kit-sql` range is `^2.0.0`, every `@hochgi/test-kit-pglite-driver` range is `^3.0.0`, and neither appears in `peerDependencies`

### Requirement: Package and factory shape (pg-drizzle.md)
The repository SHALL contain a published package
`@hochgi/test-kit-pg-drizzle` at `packages/pg-drizzle/`, on major `3`, that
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
`@electric-sql/pglite` a peer dependency ranged `^0.6.3` (equal to
`pglite-driver`'s dependency range; see "The PGlite family resolves one
pglite 0.6 copy" in `pglite-driver.md`). `@hochgi/test-kit` SHALL be a peer
at `^2.0.0`; `@hochgi/test-kit-sql` SHALL be a dependency at `^2.0.0` and
`@hochgi/test-kit-pglite-driver` a dependency at `^3.0.0`.

#### Scenario: factory resolves to the documented handle
- **WHEN** `createProbedDrizzleAdapter({ harness: rig, bootstrap })` is awaited
- **THEN** the result has `adapter`, `probe` (with `sql`, `filter`, `calls`,
  `expect`), `seed`, `reset`, `close`, `pglite` and `notifications`, and
  `notifications` is the same object as `pglite.notifications`

### Requirement: Lifecycle (pg-drizzle.md)
`reset()` SHALL drop all user tables in the `public` schema then re-run
`bootstrap`, whether or not the adapter was created with `loadDataDir`
(it never restores the snapshot). `close()` SHALL, in order:

1. stop the adapter's probe, as the adapters that dispose their probe at
   close do: a statement that reaches the probe afterwards SHALL reject
   with core's `Harness is closed.`, and a waiter still unsettled SHALL
   reject with core's `Harness closed with <n> unsettled waiter(s).`
   (`expect.intercept` and `expect.observe` register waiters; `expect.atLeast`
   does not, and settles at its own timeout);
2. reject every call held inside a transaction (recorded through a
   transaction's client, and neither settled nor forwarded yet) with an
   `Error` whose message is `pg-drizzle: closed while this call was
   pending`;
3. dispose the PGlite handle.

A transaction that a held call keeps open therefore rolls back, and so does
one queued behind it, and `close()` (and so `rig.close()`) completes
instead of waiting for them. A call held outside a transaction SHALL stay
unsettled, as before. A statement PGlite is already running SHALL settle
with its own result. When `bootstrap` throws during construction, the
factory SHALL dispose the handle and reject with the bootstrap error.

#### Scenario: reset empties tables and re-bootstraps
- **WHEN** rows are seeded and `rig.reset()` is awaited
- **THEN** the table exists and an application select returns no rows

#### Scenario: close releases PGlite
- **WHEN** `close()` is awaited
- **THEN** `pglite.pglite.closed` is `true`

#### Scenario: close completes while a call inside a transaction is pending
- **WHEN** a rule parks a select inside the SUT's `adapter.transaction(...)`, the test waits until the call is recorded, and then calls `rig.close()` without settling it
- **THEN** `rig.close()` resolves within 5 s (the test fails, not hangs, past that); the SUT's `adapter.transaction(...)` rejects with an error that is, or has as its `cause`, an `Error` with message `pg-drizzle: closed while this call was pending`; and `pglite.pglite.closed` is `true`

#### Scenario: close leaves a pending call outside a transaction unsettled
- **WHEN** a rule parks the SUT's plain `` adapter.execute(sql`select 1`) ``, the test waits until the call is recorded, and then calls `rig.close()`
- **THEN** `rig.close()` resolves within 5 s, and the SUT's `execute` has neither resolved nor rejected 500 ms later

#### Scenario: a transaction queued behind a held one does not keep close pending
- **WHEN** `db.probe.sql(/from "items"/).always().park()` is set, the SUT starts two `adapter.transaction(...)` calls at once that each select from `items`, the test waits until the first select is recorded, and then calls `rig.close()`
- **THEN** `rig.close()` resolves within 5 s; the first transaction rejects with an error that is, or has as its `cause`, the `pg-drizzle: closed while this call was pending` `Error`; and the second rejects with an error that is, or has as its `cause`, core's `Harness is closed.` `Error`

#### Scenario: a statement PGlite is running at close settles with its result
- **WHEN** the SUT starts `` adapter.execute(sql`select 1 as one`) `` under the default forward rule, the test waits until the call is recorded and, while PGlite has not finished it, calls `rig.close()`
- **THEN** `rig.close()` resolves, and the execute resolves with rows `[{ one: 1 }]`

#### Scenario: a statement PGlite is running inside a transaction at close settles with its result
- **WHEN** the SUT starts `` adapter.transaction((tx) => tx.execute(sql`select 1 as one`)) `` under the default forward rule, the test waits until the call is recorded, and then calls `rig.close()`
- **THEN** `rig.close()` resolves, and the transaction resolves with rows `[{ one: 1 }]`

#### Scenario: close rejects an unsettled waiter
- **WHEN** the test starts `db.probe.sql('select 42').expect.intercept({ within: seconds(30) })` without awaiting it, and then calls `rig.close()`
- **THEN** `rig.close()` resolves, and the waiter rejects with `Harness closed with 1 unsettled waiter(s).`

#### Scenario: bootstrap failure disposes and rethrows
- **WHEN** `bootstrap` captures the PGlite instance it is handed (`db.$client`) and then rejects with `Error('boom')`
- **THEN** `createProbedDrizzleAdapter` rejects with that error, and the captured instance's `closed` is `true`

## REMOVED Requirements

### Requirement: Every workspace package is on major version 2 (core-public-api.md)
Replaced by "Every workspace package is on its family's major" (ADDED
above): the five PGlite-family packages move to major 3.

## Flow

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

`createPgliteHandle` with `loadDataDir`: `new PGlite({ loadDataDir })`, then
`await waitReady`. If either fails, it rejects with
`Error('… @electric-sql/pglite <version> … same PGlite version …', { cause })`,
and the pg-* factory rejects before any bootstrap.

## Decisions (rung recorded)

| Decision | Outcome | Rung |
| --- | --- | --- |
| Target range | `^0.6.3` everywhere. The floor is the version verified; 0.6.2 also fixed rollback handles and the `dumpDataDir` checkpoint | Requested (P15, user-approved 2026-12-22) |
| pglite as peer or dependency | Regular dependency in pglite-driver, pg-kysely, pg-knex and pg-sequelize; pg-drizzle keeps its existing peer, equal to the driver's range | Asked (user, 2026-12-22) |
| `pg` as peer or dependency | Regular dependency, `^8.23.1`: the version CI resolves. Type parsers live in `pg-types`, which a second `pg` copy shares | Asked (user, 2026-12-22) + source (pg ≥ 8.16 pins `pg-types` 2.2.0) |
| pg-sequelize adapter | `pg.Client` over `createPgConfig(pglite).connection`, a fresh connection per client | Asked (user chose S1, 2026-12-21) + source (spike branch `spike/p15-pg-sequelize-node-postgres`) |
| Versions | All five to 3.0.0; core and the other eight unchanged; pg-* stay on core `^2.0.0` | Requested (P15 §4, user-approved) |
| Family major rule | Five on major 3, nine on major 2 (REMOVED + ADDED in core-public-api.md) | Requested (P15) + source (`packages/core/test/unit/package-graph.test.ts` enforces major 2 today) |
| Probe-visible calls in pg-sequelize | Unchanged: `START TRANSACTION;`, `COMMIT;`, `ROLLBACK;` and both connect-time statements are calls, as before | Source (baseline run on 0.3.16 with the old adapter on 2026-12-22 recorded the identical call list as the spike) |
| `BIGINT` in pg-sequelize | Returns a string (was a number) | Source (Sequelize 6.37.8: postgres `BIGINT` has no own `parse`, so it falls back to `pg.types`; baseline returned `1`/`2`, spike `'1'`/`'2'`) |
| Multi-statement raw queries in pg-sequelize | Now succeed without `bind`, with or without `replacements` (baseline: `cannot insert multiple commands into a prepared statement`); with `bind` they reject with that message | Source (baseline vs spike; `replacements` and `bind` verified on the built adapter in phases 3 and 4) |
| Other pg-sequelize result types | Listed in the requirement and the README, and pinned by one scenario: `NUMERIC`, digit-only `TEXT`, `DATE`, `INTERVAL`, ranges, `BYTEA`. 2.x coerced every digit-only string to a number (`pglite-pg-adapter` 0.0.4 `convertValue`) | Source (phase 4 review; 3.0 values re-measured on the built adapter) |
| Overlapping statements in pg-sequelize | Each settles with its own result; a pending call does not hold up the maintenance path. pglite 0.6.4's node-postgres connection sends each protocol message as its own `execProtocolStream`, outside PGlite's query lock, so two clients (or a client and `pglite.query`) interleave in PGlite's one session. 2.x ran each statement as one `pglite.query`, which the lock serialises. `seed` and `reset()` both run on the maintenance Sequelize, so each overlap scenario is two clients. The scenarios start from a connected probed Sequelize: on a fresh adapter the first probed statement waits for its connect-time calls, so nothing overlaps | Source (phase 4 review; reproduced: two `pg.Client`s hang on concurrent `select 1` / `select 2`, and a client query beside `pglite.query` fails with `portal "" does not exist`; phase 2 round 2 for the connected start) |
| pglite 0.6 transaction changes (swallowed failure rejects; `close()` waits for an open transaction) | Documented as breaking, in the driver's upgrade notes and pg-drizzle's README. The close wait is worked around in pg-drizzle only (see the pg-drizzle `close()` row) | Source (phase 5: measured on 0.6.4 against 0.3.16 through pg-drizzle; re-checked on bare PGlite 0.6.4) + packet §3 |
| pg-sequelize `bind` serialisation | `pg` serialises `bind` values, as in production; documented, not pinned by a test (the stored wall time depends on the test process's time zone) | Source (phase 5: a `Date` into `timestamp` stored `02:00` in Asia/Jerusalem on 3.0, `00:00` on 2.x; `timestamptz` identical) |
| pg-drizzle `close()` with calls still pending | Dispose the probe first, then reject only the calls held inside a transaction (`pg-drizzle: closed while this call was pending`), then dispose PGlite. Disposing follows bull, kafka, mysql, redis, mock, s3 and sqs, and makes a statement recorded during close (a queued transaction, Drizzle's `rollback to savepoint`, a SUT retry) reject with `Harness is closed.` instead of parking. Only held transaction calls are rejected, because only they keep PGlite's `close()` waiting: a call held outside a transaction is left unsettled, as every adapter leaves it, and a running statement keeps its result. Rejecting every unsettled call (the first version) also rejected running statements, which fails a Vitest run when the SUT fires a write it never handles. Only pg-drizzle: pg-kysely and pg-knex send raw `begin`/`commit`, which PGlite's `close()` does not wait for | Requested (user, 2026-12-22: fix it in this PR) + sibling precedent (`root.dispose()` at close) + source (round-4 review measured both hangs and the running-statement rejection) |
| Startup failures on the no-options and unknown-version paths | Pinned by two scenarios that replace a module in the test, because neither path is reachable through real PGlite | Source (phase 5: the `options?.loadDataDir` and version-lookup `catch` mutants survived) |
| Fold: pglite-driver.md Out-of-scope row "Validating `loadDataDir`" | Replace it: on 0.6 a non-datadir `Blob` rejects with the version hint instead of starting an empty database | Source (0.6.3 experiment) |
| Fold: pg-drizzle.md Decisions row "`@electric-sql/pglite`" | Peer `^0.6.3`, equal to the driver's range, also a devDependency | Asked (user, 2026-12-22) |
| `PGLITE_SAFE_OPTIONS`, `syncModels`'s `showIndex` stub | Kept unchanged; proving them dead is deferred | Requested scope (P15 lists them as open; nothing requests removal) |
| Version-hint error | Only when `loadDataDir` is set; message names the installed pglite version and `same PGlite version`; `cause` is the original | Requested (P15 mitigation 2, user-approved) + source (0.6.3 experiment: an empty `Blob` and a 0.3.16 dump both reject with `PGlite failed to initialize properly`) |
| Fixture for an unloadable data dir | `new Blob([])` | Source (0.6.3 experiment: it rejects cleanly; a random-bytes `Blob` also throws an uncaught zlib error that kills the process) |
| Startup failure without `loadDataDir` | Propagates unchanged | Source (0.6.3 experiment: an extension whose `setup` throws rejects `waitReady` with that error) |
| PG 19 pinned by a test | Yes, so drift is a deliberate change | Requested (P15: make Postgres drift visible) |
| README version statements | Five READMEs; upgrade notes in pglite-driver's README | Requested (P15 mitigation 1) |
| Reap scenario wait | 2500 ms, not 1500 ms | Source (phase 2: sequelize-pool evicts on a 1000 ms `setTimeout` but compares wall-clock `Date.now()`, so a reap can slip to +2000 ms) |
| Example's pg-drizzle range | `^3.0.0`, so the workspace copy stays linked | Source (phase 2: `^2.0.0` would fetch the published 2.x with a `^0.3.2` pglite peer) |
| Lockfile | One copy; regenerating needs `npm dedupe`, because a plain install keeps a stale root 0.3.16 pinned by drizzle-orm's optional peer | Source (spike) |
| pg-drizzle "Parked call vs SUT timeout" row (cites a 0.3.16 experiment) | Still holds: "a timeout thrown inside the transaction frees PGlite" is green on 0.6.3. The "outside the callback" half stays README-only | Source (pg-drizzle suite on 0.6.3, spike) |

Doc/code discrepancy noted: `APPENDIX.md` says Sequelize has "No native
adapter. No community adapter." pglite has shipped first-party node-postgres
support since 0.5.13, so that row is stale. It is updated by "APPENDIX names
pg-sequelize's adapter correctly".

## Out of scope (deferred)

| Item | Consequence of deferring |
| --- | --- |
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
| pg-drizzle: a held transaction call dropped from the probe's history (`probe.clearCalls()`, or `resetProbe`) before close | It can no longer be rejected, so `close()` waits for that transaction. A transaction blocked on anything other than this probe (another adapter's parked call, a promise that never settles) also keeps `close()` waiting |
| Settling pending calls at close in other adapters | pg-sequelize's `rig.close()` still waits for a call left pending (Sequelize's pool drain), as in 2.x. Other adapters leave pending calls unsettled at close, which does not hang. A core-wide rule would change close semantics for every adapter |
| Reporting the node-postgres cross-connection interleave to pglite upstream | pg-sequelize serialises its own clients; another consumer of `createPgConfig` with two connections on one PGlite still hangs |
| Statements of one Sequelize transaction interleaving with the other Sequelize's statements on PGlite's one session | Unchanged from 2.x: PGlite has one session, so a maintenance statement that runs between a probed transaction's statements runs inside that transaction |

## Acceptance mapping

1. `packages/core/test/unit/package-graph.test.ts`:
   - "manifests are on their family's major", replacing "all manifests are
     on major 2";
   - the MODIFIED sibling-range scenario (`^3.0.0` for
     `@hochgi/test-kit-pglite-driver`);
   - the five "PGlite family resolves one pglite 0.6 copy" scenarios
     (manifests, the example's pg-drizzle range, root `package.json`,
     `package-lock.json`);
   - "pg-sequelize depends on pg, not on pglite-pg-adapter".

   It asserts on parsed JSON only.
2. `packages/pglite-driver/test/integration/*.test.ts`:
   - "the engine is PostgreSQL 19 on database postgres";
   - "an unloadable data directory rejects with the version hint";
   - "without loadDataDir a startup failure is not wrapped";
   - "with no options at all a startup failure is not wrapped" and "an
     unknown pglite version still yields the hint", in
     `packages/pglite-driver/test/unit/startup-failure.test.ts`, which
     replaces `@electric-sql/pglite` or `node:module` (`vi.mock`).

   These assert on the handle's `maintenance.execute` and on the rejection
   (`message`, `cause`). The expected version is read from the installed
   `@electric-sql/pglite/package.json` by the test.
3. `packages/pg-{drizzle,kysely,knex,sequelize}/test/integration/load-data-dir.test.ts`:
   "each pg-* factory surfaces the hint without bootstrapping". It asserts
   on the factory's rejection and the bootstrap counter.
4. `packages/pg-sequelize/test/integration/node-postgres.test.ts` (new): the
   sixteen behaviour scenarios (the manifest scenario lives in item 1) of
   the pg-sequelize requirement. It asserts on the probed `adapter`'s
   results, on `seed` and `reset()` settling, and on `probe.calls`. The four
   overlap scenarios race each settle against a 5 s bound, so a regression
   fails rather than hangs. Also, in
   `packages/pg-sequelize/test/integration/probe.test.ts`, "filters by JSONB
   text extraction with integer cast" now expects `customer_id` to be `'2'`
   (`BIGINT`).
5. `test/docs-truth/docs-truth.test.ts`: the nine README scenarios and the
   APPENDIX scenario.
6. pg-drizzle's MODIFIED "Package and factory shape": its ranges are
   covered by items 1 and 3, and its existing factory-shape test stays.
7. pg-drizzle's MODIFIED "Lifecycle": the six new close scenarios, in
   `packages/pg-drizzle/test/integration/` next to the existing lifecycle
   tests. They assert on `rig.close()` settling within a bound, on the SUT
   promise's rejection (or its `cause`), and on `pglite.pglite.closed`. The
   three existing lifecycle scenarios keep their tests.

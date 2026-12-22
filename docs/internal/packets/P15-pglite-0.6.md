# P15 pg-*: move `@electric-sql/pglite` from `^0.3.2` to `^0.6.x`

Ticket: Dependabot PRs #27 (closed) and #44 (hochgi/test-kit), neither to be
merged as-is
Depends on: nothing; ready for `/spec-to-ship` once the open shape questions are settled
Status: shaped 2026-12-13. Updated 2026-12-21: `kysely-pglite-dialect` 1.5.0
accepts pglite 0.6 (czeidler/kysely-pglite-dialect#12), so pg-sequelize is
the only blocker left. Later on 2026-12-21: the user chose S1 for pg-sequelize,
and a spike confirmed it works (section 5). 2026-12-22: the user decided
both shape questions, keeping `pg` and pglite as regular dependencies, and
started `/spec-to-ship`.

Scope: `packages/pglite-driver`, `packages/pg-drizzle`, `packages/pg-kysely`,
`packages/pg-knex`, `packages/pg-sequelize`, and the private example
`examples/pg-drizzle-rls`.

#27 (and its re-run #44) moves six `package.json` ranges and changes nothing else. Its CI fails
typecheck at `pg-kysely/src/{driver,factory}.ts`,
`pg-sequelize/src/dialect.ts` and `pg-drizzle/src/factory.ts`. All of those
errors come from the tree holding two pglite copies: workspaces nest 0.6.3,
and the hoisted root copy stays at 0.3.16, the only version that satisfies
every adapter's peer range. None of them is an API break.

## 1. Upstream adapters and pglite 0.6 (npm, updated 2026-12-21)

| Adapter (used by) | Latest | pglite peer | Accepts 0.6? |
| --- | --- | --- | --- |
| `drizzle-orm` (pg-drizzle) | 0.45.4 (`rc` 1.0.0-rc.6 also) | `>=0.2.0`, optional | yes |
| `knex-pglite` (pg-knex) | 0.14.0 | `0.x` | yes |
| `kysely-pglite-dialect` (pg-kysely) | 1.5.0 (2026-12-21) | `0.x` | yes, from 1.5.0 (1.4.0 stopped at `^0.5.0`) |
| `@middle-management/pglite-pg-adapter` (pg-sequelize) | 0.0.4 (2026-03-03) | `^0.3.0` | **no** |

- `kysely-pglite-dialect`: czeidler/kysely-pglite-dialect#11 (issue) and
  #12 (PR) added `|| ^0.6.0`. The maintainer merged #12, widened the peer to
  `0.x`, and published 1.5.0 on 2026-12-21. pg-kysely must move its range
  from `^1.4.0` to `^1.5.0` in the migration.
- `pglite-pg-adapter`: the GitHub repo
  `middle-management/pglite-pg-adapter` returns 404, and it never shipped
  support for any pglite after 0.3. Waiting will not fix it. pg-sequelize
  needs a different adapter.

At runtime, every adapter calls only pglite's stable core: `query`, `close`,
`waitReady`, and `onNotification`/`offNotification` (the sequelize adapter).
`kysely-pglite-dialect` and `pglite-pg-adapter` import pglite **for types
only**. `knex-pglite` `require`s it at runtime, but its range already
includes 0.6.

## 2. Can the tree hold a single pglite copy?

**In this repo: yes, today, with one root override.** I tested it
(experiment reverted, nothing committed):

```jsonc
// root package.json
"overrides": { "underscore": "^1.13.8", "@electric-sql/pglite": "^0.6.3" }
```

with #27's six ranges applied:

- `npm ls @electric-sql/pglite`: one copy, 0.6.3, deduped under every
  adapter;
- `npm run build` and `npm run typecheck` (`tsc --build`): clean. All three
  #27 error sites go away, with **no source change**;
- the pglite-driver, pg-kysely, pg-knex, pg-sequelize, pg-drizzle and
  example-pg-drizzle-rls Vitest projects: 104/104 on two reruns. The first
  run right after the install had three pg-drizzle cold-start timeouts
  (5000 ms). Those tests passed alone and in both reruns; see "startup" in
  section 3.

Not run: lint, format:check, the rest of the gate, and Stryker/CRAP.

**For consumers: yes for every package except pg-sequelize.** `overrides`
are not published. I simulated a consumer install of each package's
dependency shape with pglite `^0.6.3`:

| Consumer installs | Copies |
| --- | --- |
| pg-kysely shape, dialect `^1.5.0` | one copy, 0.6.3 (re-simulated 2026-12-21; with 1.4.0 it was 0.5.17 + 0.6.3) |
| pg-sequelize shape | 0.3.16 (the adapter's peer, at the root) + 0.6.3 (nested) |
| pg-knex and pg-drizzle shapes | one copy (not simulated; follows from the ranges) |

npm installs the pg-sequelize duplicate silently, with no ERESOLVE. Because the extra copy is
only ever loaded for types, nothing breaks at runtime. Our published `.d.ts`
do not reference the adapters' types, so consumer `tsc` is unaffected too.
The cost is about 21–26 MB of unpacked install, and pg-sequelize running an
adapter outside its declared peer range.

## 3. Changes from 0.3 to 0.6 that this code relies on

`packages/pglite-driver/src` needs **no change**. I compared the
declarations of 0.3.16 and 0.6.3:

| Used | 0.3.16 → 0.6.3 |
| --- | --- |
| `new PGlite(options?)`, `waitReady`, `query`, `listen`, `unlisten`, `close`, `closed` | Same signatures. Since 0.5.13, `close()` waits for queries, execs and transactions issued before it. |
| `PGliteOptions['extensions']` | Same type. In 0.5.0 the `vector`, `pg_ivm`, `pgtap`, `pg_uuidv7`, `age` and `pg_hashids` subpath exports were **removed** and became separate npm packages. `contrib/*`, including `uuid_ossp`, which the tests use, is still there. |
| `PGliteOptions['loadDataDir']` (GH-30) | Still `Blob \| File`; loading is faster since 0.6.1. **Snapshots do not carry across versions:** a 0.3.16 `dumpDataDir('none')` loaded into 0.6.3 fails with "PGlite failed to initialize properly" (verified). |
| `dumpDataDir(compression)` (tests, README recipe) | Gains `doCheckpoint` (default `true`) in 0.6.2. Additive. |
| `Transaction`, `QueryOptions`, `Results` (pg-drizzle) | Identical declarations. |
| `types` (re-exported by pg-kysely as `pgliteTypes`) | Still exported. |
| `PGliteOptions.wasmModule` | Renamed to `pgliteWasmModule`. Not used here. |

Behaviour a test or SUT can observe:

- **Engine:** 0.3.16 runs PostgreSQL 17.5. 0.4.0 split initdb out, 0.5.0 moved
  to PG 18.3, and 0.6.0 moved to **PG 19.0**. The pglite minor chooses the
  Postgres major for every consumer test, which matters for fidelity to a
  prod Postgres.
- **Default database:** `current_database()` changes from `template1` to
  `postgres` (0.4.0; 0.4.3 also made the default user and role `postgres`).
- **Startup:** median `new PGlite()` + `waitReady` went from 229 ms to 326 ms
  (+42%, 7 runs each, this machine). Every adapter builds its own instance,
  so this cost applies per test. Main now sets `testTimeout`
  and `hookTimeout` to 60 s for the pglite projects, which covers the
  cold-start timeouts seen in section 2.
- **Transactions:** using a tx handle after its transaction has closed now
  rejects (0.5.5). Committing an aborted tx rejects with
  `TransactionAbortedError` (0.5.15). tx handles close as soon as an explicit
  rollback starts (0.6.2).

  The pg-drizzle spec's decision "Parked call vs. SUT timeout" cites a
  *PGlite 0.3.16 experiment*. The suite still passes on 0.6.3, but the spec
  phase should re-confirm that row.

## 4. Semver

The precedent from b82b1ce (pg-knex 2.0.3) still holds: a range move needs a
version bump, or the release workflow skips the package. That commit's
*level* was patch, which fit there because `knex-pglite` is an internal
detail. Here the moved thing is a public type and the database engine
itself, so **all five go major**:

| Package | From | To | Breaking because |
| --- | --- | --- | --- |
| `@hochgi/test-kit-pglite-driver` | 2.1.0 | 3.0.0 | `PgliteHandle.pglite: PGlite` is public, and PGlite is a nominal class, so a 0.3-typed consumer value no longer assigns. The engine moves from PG 17.5 to 19.0. `loadDataDir` snapshots must be rebuilt. The removed extension subpaths break `extensions` callers. |
| `@hochgi/test-kit-pg-drizzle` | 2.1.0 | 3.0.0 | The peer moves from `^0.3.2` to `^0.6.x`, which excludes every version installed today. It also exposes `pglite: PgliteHandle`. |
| `@hochgi/test-kit-pg-kysely` | 2.1.0 | 3.0.0 | `pgliteTypes` and `pglite: PgliteHandle` are public. Engine and snapshots, as above. |
| `@hochgi/test-kit-pg-knex` | 2.1.0 | 3.0.0 | No pglite type leaks, but the SUT sees PG 19 and consumer-built snapshots must match. Minor is arguable; major keeps the family's lockstep. |
| `@hochgi/test-kit-pg-sequelize` | 2.1.0 | 3.0.0 | Same reasons as pg-knex. The S1 adapter swap also changes result parsing to real `pg.types`: int8 now comes back as a string (section 5). |

The four pg-* packages move `@hochgi/test-kit-pglite-driver` from `^2.1.0` to
`^3.0.0`. The `@hochgi/test-kit` peer stays at `^2.0.0`. The example is
private, so only its range moves. Docs that pin 0.3:
`packages/pg-drizzle/README.md` (Install), and `docs/internal/spec/pg-drizzle.md`
(the requirement text and the decisions row).

## 5. Options

- **A. Migrate now, keeping pg-sequelize's adapter.** #27's ranges, pg-kysely
  on `kysely-pglite-dialect` `^1.5.0`, a root override (needed only for
  pg-sequelize's adapter), five majors. Verified green in this repo with no
  `src` change. pg-sequelize consumers carry a dead 0.3.16 copy, and
  pg-sequelize ships on an abandoned adapter outside its range. A later
  adapter swap would be a second observable change to pg-sequelize.
- **B. Migrate some packages.** Not viable. `pglite-driver` is shared, so
  leaving pg-sequelize on driver `^2` makes this workspace resolve the
  *published* 2.1.0 driver for it, not the local source, and puts two copies
  back in the tree. That is #27's failure again.
- **C. Decide pg-sequelize's adapter, then one coordinated major
  (chosen).** Both prerequisites are done: `kysely-pglite-dialect` 1.5.0
  shipped, and pg-sequelize's adapter is decided (S1) and spiked (below).
  What remains is one `/spec-to-ship` run: five packages to 3.0.0, pglite
  `^0.6.3`, `kysely-pglite-dialect` `^1.5.0`, the S1 adapter change, and the
  doc updates listed in section 4 and below. No root override is needed.

  Dependabot's #44 is #27 again. Close it when the migration PR opens, or
  sooner.

### pg-sequelize's adapter: S1, chosen and spiked

**S1: pglite's first-party `node-postgres`.** `@electric-sql/pglite/node-postgres`
exports `createPgConfig(pglite)` (since 0.5.13). Its `connection` is a fake
`pg` connection that sends protocol messages through
`pglite.execProtocolStream`, so a real `pg.Client` does its own protocol
handling and type parsing on top, as in prod. The pglite authors maintain it.
The rejected alternatives were vendoring the abandoned adapter (S2) and
keeping it (S3, which is option A).

**Spike (2026-12-21, throwaway; parked on the local branch
`spike/p15-pg-sequelize-node-postgres`, not pushed).** On the migrated
ranges (pglite `^0.6.3` everywhere, `kysely-pglite-dialect` `^1.5.0`, no
root override) the changes were:

- `pg-sequelize/src/dialect.ts` (+20/−95): both dialect modules become
  `{ Client, types: pg.types }`. `Client` subclasses `pg.Client` and takes
  a fresh `createPgConfig(pglite).connection` per instance, because
  Sequelize's pool ends idle clients and builds new ones. The probed client
  overrides `query` with the existing `interceptQuery`. `TYPES_STUB`, the
  `Pool` classes and the callback and `EventEmitter` shims all go.
- `package.json`: `@middle-management/pglite-pg-adapter` out, `pg`
  `^8.23.1` in (plus `@types/pg`). `vite.config.ts`: `'pg'` must be in
  `external`, or vite bundles `pg` and it fails at import.
- The lockfile needed `npm dedupe`. A plain `npm install` kept the stale root
  0.3.16 entry, which drizzle-orm's optional peer was pinning. After the
  dedupe, the tree holds one copy, 0.6.3.

Results:

- `npm run typecheck`, `npm run build` and pg-sequelize `lint`: clean.
- The pglite and pg-* Vitest projects: 103/104. The one failure is a real
  behaviour change. A raw `SELECT` of a `BIGINT` column now returns the
  string `'2'` where the old adapter returned the number `2`. Real `pg`
  against prod Postgres returns int8 as a string, so this is a fidelity gain,
  but consumers will see it.
- A throwaway test exercised a managed transaction commit and a rollback on
  throw. `START TRANSACTION;` and `COMMIT;` are probe calls. It also
  checked that `timestamptz` parses to `Date`, that `text[]` parses to an
  array, that a reconnect after the pool reaps an idle client (1 s) works,
  and that a multi-statement raw query without parameters works. All
  passed.
- Connect-time probe calls are unchanged: the `pg_type`/`pg_range` lookup,
  then `SHOW SERVER_VERSION`. The fake connection sends no
  `ParameterStatus`, so Sequelize still asks for the version.

Not covered by the spike: Stryker/CRAP, the rest of the gate, and
`examples/`, which does not use pg-sequelize.

Open for the spec:

- **`pg` as a dependency or a peer.** The type-parser registry is *not*
  per `pg` copy. It lives in the separate `pg-types` package, which pg ≥ 8.16
  pins at exactly 2.2.0 (older 8.x: `^2.1.0`), so a second `pg` copy almost
  always shares the consumer's registry. A prod-side
  `pg.types.setTypeParser(20, …)` or `pg.defaults.parseInt8` applies either
  way. A peer would still share prod's exact `pg` version and its other
  `pg.defaults`. Against that, pglite's fake connection relies on `pg.Client`
  internals (the undocumented `connection` option, `parsedStatements`,
  `submittedNamedStatements`), and pglite itself tests against `pg`
  `^8.14.0`. A peer would make a consumer on an older `pg` upgrade their prod
  driver before they could install the kit; with a dependency, npm reuses
  their copy when it is in range and nests a tested one when it is not.
  **Decided (user, 2026-12-22): a regular dependency**, with a range CI
  actually exercises.
- **The int8/`numeric` string change.** Update the failing test to `'2'`,
  and state the change in the pg-sequelize README as part of the 3.0.0
  break.
- **Old workarounds that may now be dead.** `PGLITE_SAFE_OPTIONS` exists
  because "PGlite does not support multiple commands in a single prepared
  statement", but multi-statement simple queries now work. The `showIndex`
  stub in `syncModels` exists because PGlite returned array columns that
  crashed Sequelize, and arrays now parse through `pg.types`. Keep both, or
  prove them dead and remove them.
- **Docs that name the old adapter:** `packages/pg-sequelize/README.md`
  (intro, the flow diagram, "`pglite-pg-adapter` is young") and
  `APPENDIX.md` §2a and the verdict.

## Recommendation

**C with S1: one coordinated major, now unblocked.** Every package moves
once, every consumer gets one pglite copy, and pg-sequelize leaves an
unmaintained dependency in the same major. Both shape questions are decided
(regular dependencies; see above and below), and `/spec-to-ship` runs on
this packet.

## Shape question: pglite as a peer (decided: no)

Should `@electric-sql/pglite` become a **peer** of `pglite-driver` and every
pg-* package, as pg-drizzle already has it? The two shapes differ only when
the consumer's own pglite does not fit the kit's range. A dependency then
gets a silent second copy; a peer gets a loud ERESOLVE from npm (pnpm warns,
and yarn never auto-installs peers). For pglite a second copy is a real
hazard:

- the consumer's snapshot Blob comes from their copy and fails in the kit's
  with an opaque "PGlite failed to initialize properly";
- `PgliteHandle.pglite` is a nominal `PGlite`, so it does not type-check
  against the consumer's `PGlite`;
- mutating pglite's `types` only affects one copy, which is why pg-kysely
  exports `pgliteTypes`.

pg-drizzle already peers pglite while its own `pglite-driver` depends on it,
so the two copies line up only by range luck.

The costs of a peer: yarn users add pglite by hand; every future pglite move
is a two-package bump for consumers; and each extra minor in the range is
another CI target. A single-minor range, `^0.6.3`, keeps that cost at zero
today, and can widen later as a minor release. Switching is a breaking
change in itself, so it is free inside this major and costs another major
later. Peers do not fix `file:`-linked local checkouts, which resolve peers
from the checkout's own `node_modules`.

**Decided (user, 2026-12-22): keep pglite a regular dependency** of
pglite-driver, pg-kysely, pg-knex and pg-sequelize. The kit is dev-only, and
every hazard a duplicate copy causes is loud and caught in tests (a snapshot
throws at construction, a `PGlite` mismatch fails to compile). A peer would
only move that error to install time, and every consumer would pay for it.
pg-drizzle keeps its existing pglite peer. Its range must equal
pglite-driver's dependency range so npm installs a single copy.

The silent risk that does reach prod is Postgres version drift, and neither
shape fixes it. Two cheap mitigations ride this change:

1. Each pg-* README states the Postgres major the kit runs.
2. When construction with `loadDataDir` fails, `createPgliteHandle` rethrows
   with the kit's pglite version and a hint that the snapshot must come from
   the same version.

Out: Prisma and other drivers; PGliteWorker; PGlite version matrices beyond
the floor and ceiling; any change to #27 or #44 themselves.

# P15 pg-*: move `@electric-sql/pglite` from `^0.3.2` to `^0.6.x`

Ticket: Dependabot PRs #27 (closed) and #44 (hochgi/test-kit), neither to be
merged as-is
Depends on: a decision on pg-sequelize's adapter (section 5)
Status: shaped 2026-12-13. Updated 2026-12-21: `kysely-pglite-dialect` 1.5.0
accepts pglite 0.6 (czeidler/kysely-pglite-dialect#12), so pg-sequelize is
the only blocker left. `/spec-to-ship` has not been started.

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
| `@hochgi/test-kit-pg-sequelize` | 2.1.0 | 3.0.0 | Same reasons as pg-knex. An adapter swap would also change the connect-time statements the probe records. |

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
  (recommended).** The kysely prerequisite is done. What remains:
  1. Pick pg-sequelize's adapter (below), and spike it if it is S1.
  2. One `/spec-to-ship` run: five packages to 3.0.0, pglite `^0.6.3`,
     `kysely-pglite-dialect` `^1.5.0`, the pg-sequelize adapter change,
     and the spec and README updates listed in section 4. With S1 or S2, no
     root override is needed.

  Dependabot's #44 is #27 again. Close it when the migration PR opens, or
  sooner.

### pg-sequelize's adapter

- **S1. pglite's first-party `node-postgres` (lean).**
  `@electric-sql/pglite/node-postgres` exports `createPgConfig(pglite)`
  (since 0.5.13): a fake `pg` connection for a real `pg` `Client`/`Pool`.
  Probing stays at `query`. It is maintained by the pglite authors, so it
  tracks pglite. It also swaps today's `TYPES_STUB` for real `pg.types`,
  which brings result parsing closer to prod. The costs: `pg` becomes a
  dependency (or a peer) of pg-sequelize; Sequelize's connect-time
  statements, which the probe records, may change; and none of this is
  verified. A throwaway spike (Sequelize `authenticate`, `sync`, a probed
  query, a transaction, LISTEN/NOTIFY) answers that before the spec.
- **S2. Vendor `@middle-management/pglite-pg-adapter`.** MIT, 366 lines of
  compiled JS. Its behaviour is known, and there is a single copy, but we own
  the adapter from then on.
- **S3. Keep the abandoned adapter.** This is option A for pg-sequelize.

## Recommendation

**C, with S1 if a short spike holds up, otherwise S2.** Every package moves
once, every consumer gets one pglite copy, and pg-sequelize leaves an
unmaintained dependency in the same major instead of a second one.

If you want PG 19 sooner, A is the verified, low-effort fallback: no `src`
change, five version bumps, and the pg-sequelize duplicate documented in its
README.

## Open shape question (decide before the spec)

Should `@electric-sql/pglite` become a **peer** of `pglite-driver` and every
pg-* package, as pg-drizzle already has it? Then the consumer owns the one
copy and picks a Postgres major that matches prod. pg-kysely's `pgliteTypes`
workaround and the "same PGlite version" snapshot rule would stop being
traps. The cost: peer conflicts become loud ERESOLVE errors instead of silent
duplicates, and CI should cover the lowest and highest versions in the
range. If this is ever going to happen, this major is the cheapest time.

Out: Prisma and other drivers; PGliteWorker; PGlite version matrices beyond
the floor and ceiling; any change to #27 or #44 themselves.

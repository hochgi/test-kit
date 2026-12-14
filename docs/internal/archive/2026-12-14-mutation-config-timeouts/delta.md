# Mutation and CRAP runs keep the scoped packages' timeouts and need Docker when they score mysql

Applies to: docs/internal/spec/ci-gate.md ("Mutation-only Vite config aliases
workspace packages to source", "Per-package mutation runner", "CRAP scores
source functions from istanbul coverage")
Also touches: `packages/{pglite-driver,pg-kysely,pg-knex,pg-sequelize,pg-drizzle}/vite.config.ts`,
`packages/mysql/test/integration/*.ts`, `scripts/mutation-package.sh`,
`scripts/crap-changed.sh`, `.cursor/skills/mutation-testing/SKILL.md` and
`.cursor/skills/write-failing-tests/SKILL.md` with their mirrors
Packet: none (maintainer brief from the phase 5 verifier on hochgi/test-kit#46)
Ticket: none

**Semver.** None. No `packages/*/src` file changes. `vite.config.ts` and
`test/` are not published (`files` is `dist/**/*` and `LICENSE`).

**Why.** `vitest.mutation.config.ts` is one flat project (this capability
forbids `test.projects`, which sidesteps stryker-js#6192), and it set no
timeouts, so every mutation and CRAP run used Vitest's 5 s test / 10 s hook
defaults, even for `packages/mysql`, whose own config allows 120 s for a
Testcontainers start. The phase 5 verifier on #46 saw `npm run crap:changed`
exit 1 with no report twice in a row: all 15 PGlite test files timed out once,
and the two mysql integration files failed with `HookTimeoutError: Hook timed
out in 10000ms` another time. Measured on an idle 18-core machine, the first
test of each PGlite file (a cold PGlite boot) takes about 3.4 s under the
istanbul run, so a moderately loaded machine crosses 5 s.

Separately, both mysql integration files skip their suites when `docker info`
fails or takes longer than 5 s. Under load, that turns a mysql mutation run
into a dry run with no covering tests, and it turns `crap:changed` on mysql
`src` into a report that scores the patch as uncovered. Neither says why.

## ADDED Requirements

### Requirement: The mutation config keeps the scoped packages' declared timeouts
`vitest.mutation.config.ts` SHALL set `test.testTimeout` and
`test.hookTimeout` to the longest value that any package in the run's scope
declares for that option in its own `packages/<dir>/vite.config.ts`. The scope
is the set of packages whose tests the include collects: `<name>` when
`.stryker-package` contains `<name>`, every package except `mysql` when it
contains `core`, and every package when `.stryker-package` is absent. When no
scoped package declares an option, the config SHALL leave that option unset,
so Vitest's default applies.

#### Scenario: a mysql mutation run keeps mysql's timeouts
- **WHEN** `.stryker-package` contains `mysql` and the mutation Vite config is
  loaded
- **THEN** its `test.testTimeout` and `test.hookTimeout` equal the values
  `packages/mysql/vite.config.ts` declares

#### Scenario: the CRAP run takes the longest of every package's timeouts
- **WHEN** `.stryker-package` is absent and the mutation Vite config is loaded
- **THEN** its `test.testTimeout` and `test.hookTimeout` equal the longest
  value any `packages/*/vite.config.ts` declares for that option

#### Scenario: a core mutation run does not take mysql's timeouts
- **WHEN** `.stryker-package` contains `core` and the mutation Vite config is
  loaded
- **THEN** its `test.testTimeout` and `test.hookTimeout` equal the longest
  value any package other than `mysql` declares for that option

#### Scenario: a package that declares no timeouts runs on Vitest's defaults
- **WHEN** `.stryker-package` contains `mock` and the mutation Vite config is
  loaded
- **THEN** its `test.testTimeout` and `test.hookTimeout` are unset

### Requirement: PGlite-backed packages declare their own timeouts
The `vite.config.ts` of `pglite-driver`, `pg-kysely`, `pg-knex`,
`pg-sequelize` and `pg-drizzle` SHALL each declare `test.testTimeout` and
`test.hookTimeout` of at least 60 000 ms. Their tests boot PGlite (Postgres
compiled to WASM) inside tests and hooks.

#### Scenario: every PGlite-backed package declares at least 60 s
- **WHEN** each of those five configs is loaded
- **THEN** its `test.testTimeout` and `test.hookTimeout` are each at least
  60 000

### Requirement: Scoring mysql requires Docker
Both `packages/mysql/test/integration` test files SHALL decide whether Docker
is reachable by running `docker info`. When it fails and the environment variable
`TEST_KIT_REQUIRE_DOCKER` is `1`, loading either file SHALL fail with an
error that names `TEST_KIT_REQUIRE_DOCKER`. When the variable is unset, an
unreachable Docker SHALL skip both suites, as today.

`scripts/mutation-package.sh` SHALL set `TEST_KIT_REQUIRE_DOCKER=1` for
Stryker when the package is `mysql`, and SHALL NOT set it for any other
package. `scripts/crap-changed.sh` SHALL set it for the coverage run when a
changed production file is under `packages/mysql/src/`, and SHALL NOT set it
otherwise. `npm run crap` SHALL NOT set it: it
scores every package, so requiring Docker would block it on a machine without
Docker for work that never touched mysql.

#### Scenario: required but unreachable Docker fails the mysql run
- **WHEN** the mysql integration tests run under the mutation Vite config with
  `TEST_KIT_REQUIRE_DOCKER=1` and a `docker` on `PATH` that exits non-zero
- **THEN** Vitest exits non-zero, and both files fail to load with an error
  that names `TEST_KIT_REQUIRE_DOCKER`

#### Scenario: unreachable Docker without the variable still skips
- **WHEN** the same run has `TEST_KIT_REQUIRE_DOCKER` unset
- **THEN** Vitest exits 0 and reports the suites' tests as skipped

#### Scenario: mysql mutation requires Docker, other packages do not
- **WHEN** `scripts/mutation-package.sh` runs with a stub Stryker, once for
  `mysql` and once for another package
- **THEN** Stryker sees `TEST_KIT_REQUIRE_DOCKER=1` for `mysql` and does not
  see it set for the other package

#### Scenario: npm run crap does not require Docker
- **WHEN** root `package.json` `scripts.crap` is read
- **THEN** it does not name `TEST_KIT_REQUIRE_DOCKER`

#### Scenario: crap:changed requires Docker only for a mysql src change
- **WHEN** `scripts/crap-changed.sh` runs with stub `npx` and stub
  `crap-report.js`, once on a tree whose changed src includes
  `packages/mysql/src/` and once on a tree whose changed src does not
- **THEN** the coverage run sees `TEST_KIT_REQUIRE_DOCKER=1` in the first
  case and does not see it set in the second

## MODIFIED Requirements

n/a. The three existing requirements keep their text; the ADDED requirements
above sit after "Per-package mutation runner" on fold.

## REMOVED Requirements

n/a

## Flow

n/a

## Decisions (rung recorded)

| Decision | Outcome | Rung |
| --- | --- | --- |
| Per-project timeouts via `test.projects` in the mutation config | Not done. This capability forbids `test.projects` there (stryker-js#6192); one flat project takes the longest timeout its scoped packages declare instead | Source (`ci-gate.md`, out-of-scope row on #6192) |
| Read each package's timeouts from its own `vite.config.ts` rather than hard-code 120 s in the mutation config | The package config stays the one place a package's timeouts live, and a mock or core mutation run does not wait 120 s on every hung mutant | Source (`packages/mysql/vite.config.ts`) + measurement: loading all 14 package configs takes about 0.3 s |
| PGlite timeouts live in each PGlite package's `vite.config.ts`, not as a floor in the mutation config | `npm test` boots the same PGlite and is just as exposed under load | Source (the tests boot PGlite inside tests and hooks) |
| PGlite timeout is 60 s | The slowest PGlite test took 17 s in a CRAP run throttled to background QoS (`taskpolicy -b`), against 3.4 s on an idle machine; 30 s left under 2× headroom. A genuinely hung PGlite test now fails after 60 s instead of 5 s | Measurement: under the same throttle the old config failed all 15 PGlite files (14 `Test timed out in 5000ms`, 9 `Hook timed out in 10000ms`) and the new one passed 58 of 58 files |
| Docker requirement is an opt-in variable the scripts set, not a default | `npm test` must still pass on a machine without Docker | Source (mysql test headers: "skipped via `describe.skipIf` when Docker is not reachable") |
| Core mutation runs take the PGlite packages' 60 s | A core run executes every in-process package's tests, PGlite ones included, so it needs their allowance. A core mutant that hangs an awaited promise now fails after up to 60 s instead of 5 s (Stryker's own per-mutant timeout, `timeoutMS` 60 s plus 1.5× the covering tests' time, is the same order) | Source (`mutationTestGlobs`, `stryker.config.mjs`) |
| `test:mutation:changed` stops at mysql when Docker is unreachable | `mutation-incremental.sh` already runs each package under `set -e` and stops at the first runner that fails, so the packages after mysql are not mutated. A run that silently scored mysql against no tests was worse | Source (`scripts/mutation-incremental.sh`) |
| One probe module, `packages/mysql/test/integration/docker.ts`, shared by both files | The two files carried copies of the same probe; the variable and the timeout now live in one place | Source |
| Probe allows 30 s instead of 5 s | A loaded Docker Desktop can take more than 5 s; an unreachable daemon or a missing binary fails fast anyway, so only a hung daemon pays the longer wait | Measurement (`docker info` ≈ 0.1 s idle) |

## Out of scope (deferred)

| Item | Consequence of deferring |
| --- | --- |
| Requiring Docker in `npm run crap` | The whole-repo report still scores mysql `src` as uncovered on a machine without Docker |
| A timeout multiplier for instrumented runs | A package whose tests pass close to their own timeout under `npm test` can still time out under Stryker or istanbul; raise that package's own timeout |

## Acceptance mapping

1. Loading `vitest.mutation.config.ts` with `.stryker-package` = `mysql` gives the `testTimeout` and `hookTimeout` that `packages/mysql/vite.config.ts` declares.
2. With `.stryker-package` absent, both equal the longest value any `packages/*/vite.config.ts` declares.
3. With `.stryker-package` = `core`, both equal the longest that any package other than `mysql` declares.
4. With `.stryker-package` = `mock`, both are unset.
5. The five PGlite-backed packages' configs each declare both at 60 000 or more.
6. A mysql integration run under the mutation config, with a failing `docker` on `PATH`, exits non-zero with both files failing to load on an error naming `TEST_KIT_REQUIRE_DOCKER` when that variable is `1`, and exits 0 with every test skipped when it is unset.
7. `scripts/mutation-package.sh` hands Stryker `TEST_KIT_REQUIRE_DOCKER=1` for `mysql` only.
8. `scripts/crap-changed.sh` hands the coverage run `TEST_KIT_REQUIRE_DOCKER=1` only when the changed src includes `packages/mysql/src/`.
9. Root `scripts.crap` does not name `TEST_KIT_REQUIRE_DOCKER`.

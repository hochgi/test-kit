# CI gate

What currently gates a change to this repository: GitHub Actions runs the
whole `npm run check` on every pull request and every push to `main`, with
no secrets, plus a dry run of the release. Publishing is a separate, manual
workflow. There are no git hooks (no husky, no lefthook).
`npm run lint` enforces the complexity budget and type-seam rules as a
ratchet (P09 / RD-24150). P10 (RD-24151) extracted s3 `handleList` to
complexity ≤ 12 and deleted the P09 next-line disable.

Folded from the P09 delta (RD-24150), preserved at
`docs/internal/archive/2026-09-10-P09-blinker-ratchet/delta.md`.
P10 list-contract current truth is `docs/internal/spec/s3-backing.md`;
its delta is at
`docs/internal/archive/2026-09-10-P10-s3-handlelist-decomposition/delta.md`.
P12 (RD-24153) landed per-package Stryker and CRAP; they are not a
step of `npm run check`. Phase 5 runs `test:mutation:changed` and
`crap:changed`. Folded from
`docs/internal/archive/2026-09-17-P12-mutation-and-crap/delta.md`.
RD-24255 collapsed the per-package runner's three `--mutate` flags into
one comma-joined glob; the repeated flag had made every package
instrument zero mutants.
hochgi/test-kit#48 made mutation and CRAP runs keep the timeouts their
scoped packages declare, gave the PGlite-backed packages their own, and made
scoring mysql require Docker. Folded from
`docs/internal/archive/2026-12-14-mutation-config-timeouts/delta.md`.
hochgi/test-kit#60 added a check that every Vitest project with typecheck
enabled compiles its type tests. Folded from
`docs/internal/archive/2026-12-15-typecheck-tsconfig-guard/delta.md`.

When the repository went public, CircleCI (path-filtered per-package
`vn-ci` workflows, auto-publish to GitHub Packages on merge, main-only
backup and audit) was replaced by `.github/workflows/ci.yml` and
`.github/workflows/release.yml`. The requirements that described CircleCI
were removed rather than archived; the previous text is in git history.

## Requirements

### Requirement: Root check script
The repository SHALL expose a root npm script named `check` that runs the
existing root scripts `format:check`, `lint`, `typecheck`, `build`, and `test`,
in that order, each joined to the next with `&&` so the chain stops at the first
non-zero exit.

#### Scenario: check script is defined
- **WHEN** the root `package.json` `scripts` map is read
- **THEN** it contains `check` whose command invokes those five scripts in that
  order, separated only by `&&`

#### Scenario: check is fail-closed
- **WHEN** the `check` script command is inspected
- **THEN** it does not use `;` or `&` between steps in a way that would continue
  after a failure

### Requirement: Pull-request CI runs the whole gate without secrets
`.github/workflows/ci.yml` SHALL trigger on `pull_request` and on `push`
to `main`, with no `paths` / `paths-ignore` filter and no
`pull_request_target`. It SHALL run `npm ci` and then `npm run check`.
It SHALL NOT reference any secret or request `id-token`, and its
top-level `permissions` SHALL be `contents: read`. Its Node matrix SHALL
include the minimum major named by root `engines.node`. It SHALL run
`node scripts/publish-unpublished.mjs --dry-run`. `.circleci/` SHALL
NOT exist.

#### Scenario: ci workflow runs on every pull request and on main, with no path filter
- **WHEN** `.github/workflows/ci.yml` is read
- **THEN** its triggers are exactly `pull_request` and `push`, `push` is
  limited to `main`, and it contains no `paths:`, `paths-ignore:`, or
  `pull_request_target`

#### Scenario: ci workflow runs npm run check after npm ci
- **WHEN** the `run:` steps of `ci.yml` are listed
- **THEN** `npm run check` comes after `npm ci`

#### Scenario: ci workflow holds no secrets and only read permission
- **WHEN** `ci.yml` is read
- **THEN** it contains no `secrets.` and no `id-token`, and top-level
  `permissions` is `contents: read`

#### Scenario: ci workflow tests the minimum Node major from engines
- **WHEN** root `engines.node` (`>=<major>`) and the `ci.yml` node matrix are read
- **THEN** the matrix contains that major

#### Scenario: ci workflow dry-runs the release
- **WHEN** the `run:` steps of `ci.yml` are listed
- **THEN** one is `node scripts/publish-unpublished.mjs --dry-run`

#### Scenario: CircleCI is gone
- **WHEN** the repository root is listed
- **THEN** `.circleci/` does not exist

### Requirement: Releases are manual and isolated
`.github/workflows/release.yml` SHALL trigger only on
`workflow_dispatch`. It SHALL run `npm run check` before
`node scripts/publish-unpublished.mjs`. It SHALL request
`id-token: write` (npm trusted publishing and provenance), run in the
`npm` environment, and reference no secret other than `NPM_TOKEN`
(the first-publish fallback). `scripts/publish-unpublished.mjs` SHALL
publish, in dependency order, every `packages/*` workspace whose
manifest version is not yet on the npm registry, and SHALL skip one that
is.

#### Scenario: release workflow only runs on manual dispatch
- **WHEN** `release.yml` is read
- **THEN** its only trigger is `workflow_dispatch`

#### Scenario: release workflow runs the gate before publishing
- **WHEN** the `run:` steps of `release.yml` are listed
- **THEN** `node scripts/publish-unpublished.mjs` comes after `npm run check`

#### Scenario: release workflow uses OIDC in a protected environment and no other secret
- **WHEN** `release.yml` is read
- **THEN** it requests `id-token: write`, runs in environment `npm`, and
  the only secret it names is `NPM_TOKEN`

### Requirement: Every published package is publicly publishable
Root `LICENSE` SHALL be the MIT license. Each of the fourteen
`packages/<name>/package.json` manifests SHALL have `license` `MIT`,
`publishConfig` exactly `{ "access": "public", "provenance": true }`, and
`LICENSE` in `files`, and `packages/<name>/LICENSE` SHALL equal the root
`LICENSE`. The repository SHALL NOT commit a root `.npmrc`.

#### Scenario: each package is MIT, public, provenance-signed, and ships the license
- **WHEN** root `LICENSE` and each package manifest and `LICENSE` are read
- **THEN** each meets the requirement above

#### Scenario: no committed npmrc points the scope at a private registry
- **WHEN** the repository root is listed
- **THEN** `.npmrc` does not exist

### Requirement: No cross-repo Claude launch config
The path `.claude/launch.json` SHALL NOT exist on disk.

#### Scenario: launch.json is absent
- **WHEN** the filesystem is inspected at `.claude/launch.json`
- **THEN** the path does not exist

### Requirement: Local Claude settings do not undercut read-only phases
If `.claude/settings.local.json` exists, its `permissions.allow` list SHALL NOT
contain `Bash(git push *)`, `Bash(gh pr *)`, or any `Read(//Users/…/dev/**)`
grant that reaches across sibling checkouts.

#### Scenario: forbidden grants are absent when the file exists
- **WHEN** `.claude/settings.local.json` exists
- **THEN** none of those permission strings appear in it

#### Scenario: missing local settings file is allowed
- **WHEN** `.claude/settings.local.json` does not exist
- **THEN** this requirement is satisfied (fresh clone / CI)

### Requirement: gitignore tracks harness, ignores local Claude state
Root `.gitignore` SHALL ignore `.claude/settings.local.json` and
`.claude/worktrees/`, and SHALL NOT ignore the entire `.claude/` directory.
It SHALL also ignore `.stryker-tmp`, `reports/mutation`, `coverage`,
`stryker.log`, and `.stryker-package`.

#### Scenario: gitignore is narrowed
- **WHEN** root `.gitignore` is read
- **THEN** it lists `.claude/settings.local.json` and `.claude/worktrees/`, and
  it has no ignore pattern that is exactly `.claude/`

#### Scenario: gitignore lists mutation artifacts
- **WHEN** root `.gitignore` is read
- **THEN** it contains `.stryker-tmp`, `reports/mutation`, `coverage`,
  `stryker.log`, and `.stryker-package`

### Requirement: Vitest projects live in vitest.config.ts
Root `vitest.config.ts` SHALL be the Vitest config that lists every test
project under `test.projects`. The repository SHALL NOT contain
`vitest.workspace.ts`. Root `package.json` `lint` and `format:check`
SHALL name `vitest.config.ts`. `npm test` SHALL keep using each package's own
`vite.config.ts` (built `dist/` via package name), not the mutation
aliases.

#### Scenario: defineWorkspace and vitest.workspace.ts are gone
- **WHEN** the repository root is listed and `vitest.config.ts` is read
- **THEN** `vitest.workspace.ts` does not exist, `vitest.config.ts`
  contains `test.projects` and does not contain `defineWorkspace`, and
  `test.projects` includes `packages/core`, `packages/mock`,
  `test/ci-gate`, `test/harness-prose`, `test/harness-scaffold`, and
  `test/docs-truth`

#### Scenario: root scripts name vitest.config.ts
- **WHEN** root `package.json` scripts `lint` and `format:check` are read
- **THEN** each names `vitest.config.ts` and none names
  `vitest.workspace.ts`

### Requirement: Every Vitest typecheck project compiles its type tests
For every project that root `vitest.config.ts` lists in `test.projects`, when
that project's config file sets `test.typecheck.enabled` to `true`, the config
SHALL set `test.typecheck.tsconfig`, and that path, resolved against
the project directory, SHALL name an existing tsconfig file. Every file that the
project's typecheck include matches SHALL be one of that tsconfig's root files,
as TypeScript resolves its `files`, `include` and `exclude`. There SHALL be at
least one such file.

A project's config file is the one Vitest picks for a directory entry: the
first of `vitest.config` and then `vite.config`, each tried with `.ts`, `.mts`,
`.cts`, `.js`, `.mjs` and `.cjs`, that exists in the project directory. A
project directory with no config file runs on Vitest's defaults, where
typecheck is off, so it is not checked. A `test.projects` entry that does not
name an existing directory fails the check.

The typecheck include is `test.typecheck.include`, or Vitest's default
typecheck include when that is unset, matched relative to the project
directory. Files matched by `test.typecheck.exclude`, or by Vitest's default
exclude when that is unset, are not counted. A project whose config does not
enable typecheck is not checked.

The check SHALL report each project it rejects by its `test.projects` entry. It
SHALL give the reason: `typecheck.tsconfig` unset, the tsconfig file missing,
no file matched, or the matched files that the tsconfig leaves out.

Why: Vitest 5's typecheck mode runs `tsc --noEmit` with the project directory
as `cwd`, and adds `-p <project>/<typecheck.tsconfig>` only when that option is
set. Unset, `tsc` uses the nearest `tsconfig.json`. In every package here that
is the build config, which includes `src/` and excludes `test/`. So core's and
mock's `test/types/*.test-d.ts` were never compiled, and every `expectTypeOf`
and `@ts-expect-error` in them passed. hochgi/test-kit#55 and
hochgi/test-kit#56 fixed the two packages, and hochgi/test-kit#60 added this
check so the gap cannot come back silently.

#### Scenario: every typecheck project in the repository compiles its type tests
- **WHEN** the config of every project in root `vitest.config.ts`
  `test.projects` is loaded and checked
- **THEN** no project is rejected, and at least one project enables typecheck

#### Scenario: the workspace check reports each project by its entry
- **WHEN** the check runs on a fixture workspace whose root `vitest.config.ts`
  lists `a`, `b` and `c` in `test.projects`, where `a` enables typecheck
  without `typecheck.tsconfig`, `b` enables typecheck with a tsconfig that
  covers its one type test, and `c` has no config file
- **THEN** it checks the entries `a`, `b` and `c`, in that order. Exactly `a`
  and `b` enable typecheck. The only rejection is `a`, for `typecheck.tsconfig`
  unset

#### Scenario: a vitest.config.ts beside vite.config.ts is the config checked
- **WHEN** the check runs on a fixture project whose `vite.config.ts` sets no
  typecheck, and whose `vitest.config.ts` enables typecheck, includes
  `test/types/**/*.ts`, and does not set `typecheck.tsconfig`
- **THEN** it rejects the project and says `typecheck.tsconfig` is unset

#### Scenario: a typecheck project with no typecheck.tsconfig is rejected
- **WHEN** the check runs on a fixture project whose config enables typecheck,
  includes `test/types/**/*.ts`, and does not set `typecheck.tsconfig`
- **THEN** it rejects the project and says `typecheck.tsconfig` is unset

#### Scenario: a tsconfig that leaves out a type test is rejected
- **WHEN** the check runs on a fixture project whose `typecheck.tsconfig`
  includes `src/**/*.ts`, and whose typecheck include matches
  `test/types/a.test-d.ts`
- **THEN** it rejects the project and names `test/types/a.test-d.ts`

#### Scenario: an unset typecheck.include falls back to Vitest's default
- **WHEN** the check runs on a fixture project whose config enables typecheck
  without setting `typecheck.include`, whose tsconfig includes `src/**/*.ts`,
  and which contains `test/b.test-d.ts`
- **THEN** it rejects the project and names `test/b.test-d.ts`

#### Scenario: a typecheck.tsconfig that names no file is rejected
- **WHEN** the check runs on a fixture project whose typecheck include matches
  `test/types/a.test-d.ts`, and whose `typecheck.tsconfig` is
  `./test/types/tsconfig.json`, which does not exist
- **THEN** it rejects the project and names `./test/types/tsconfig.json`

#### Scenario: a file the typecheck exclude matches is not counted
- **WHEN** the check runs on a fixture project whose typecheck include is
  `test/**/*.test-d.ts` and exclude is `test/legacy/**`, whose
  `typecheck.tsconfig` includes `test/types/**/*.ts`, and which contains
  `test/types/a.test-d.ts` and `test/legacy/c.test-d.ts`
- **THEN** it does not reject the project

#### Scenario: a typecheck include that matches no file is rejected
- **WHEN** the check runs on a fixture project whose typecheck include is
  `test/types/**/*.ts`, with no file under `test/types/`
- **THEN** it rejects the project and says no file matched

#### Scenario: a project that does not enable typecheck is not checked
- **WHEN** the check runs on a fixture project whose config sets no
  `typecheck.enabled` and no `typecheck.tsconfig`
- **THEN** it does not reject the project

#### Scenario: a tsconfig that covers every type test is accepted
- **WHEN** the check runs on a fixture project whose typecheck include matches
  `test/types/a.test-d.ts`, and whose `typecheck.tsconfig` is
  `./test/types/tsconfig.json` with `include` `["./**/*.ts"]`
- **THEN** it does not reject the project

### Requirement: Mutation-only Vite config aliases workspace packages to source
Root `vitest.mutation.config.ts` SHALL alias every published
`@hochgi/test-kit*` workspace package name to that package's
`packages/<dir>/src/index.ts`. It SHALL NOT enable Vitest typecheck. It
SHALL NOT list `test.projects` and SHALL NOT import `defineWorkspace`.
It SHALL set `test.server.deps.inline` so `@hochgi/` packages are
transformed. Test include SHALL be scoped to one package via
`.stryker-package`, not to repository-root `test/`.

Stryker SHALL load this file via `vitest.configFile` and SHALL set
`vitest.related` to `false`. It SHALL NOT rely on Stryker `vitest.dir`
as the scoping mechanism.

#### Scenario: mutation config aliases each workspace package to src/index.ts
- **WHEN** `vitest.mutation.config.ts` is loaded
- **THEN** its resolve aliases map `@hochgi/test-kit` to
  `packages/core/src/index.ts` and `@hochgi/test-kit-mock` to
  `packages/mock/src/index.ts`, and every other published workspace
  package name under `packages/*/package.json` has a corresponding
  alias to that directory's `src/index.ts`

#### Scenario: mutation config does not load the default project graph
- **WHEN** `vitest.mutation.config.ts` is read
- **THEN** it does not contain `defineWorkspace` or `test.projects`, and
  it sets typecheck enabled to false

#### Scenario: Stryker uses the mutation config and disables related mode
- **WHEN** the Stryker config is read
- **THEN** `testRunner` is `vitest`, `vitest.configFile` is
  `vitest.mutation.config.ts`, and `vitest.related` is `false`

#### Scenario: mutation vitest loads source, not dist
- **WHEN** `npx vitest run --config vitest.mutation.config.ts` is run
  against `packages/core/test/unit/duration.test.ts` after writing the
  package name `core` to `.stryker-package`
- **THEN** the run's resolved `@hochgi/test-kit` module path contains
  `packages/core/src` and does not contain `packages/core/dist`

### Requirement: Per-package mutation runner
`scripts/mutation-package.sh` SHALL take a published package directory
name, write that name to repository-root `.stryker-package`, and invoke
Stryker with `mutate` limited to the `.ts` and `.tsx` sources under
`packages/<name>/src`, excluding `*.d.ts`.

The mutation Vite config SHALL include `packages/<name>/test/**/*.test.ts`
for that name. When the name is `mysql`, that include SHALL NOT be
listed in `test.exclude` (Vitest exclude wins over include). When the
name is `core`, it SHALL also include `packages/*/test/**/*.test.ts`
except `packages/mysql/test/**` and except these core layout files:

- `packages/core/test/unit/rig-docs-naming.test.ts`
- `packages/core/test/unit/rig-rename-layout.test.ts`
- `packages/core/test/unit/package-graph.test.ts`
- `packages/core/test/unit/rig-public-surface.test.ts`

When `.stryker-package` is absent (the `crap` / `crap:changed` path),
include SHALL be `packages/*/test/**/*.test.ts` and SHALL NOT exclude
`packages/mysql/test/**`.

Stryker `concurrency` SHALL be `1` when the package is `mysql` and SHALL
be greater than `1` for in-process packages. `thresholds.break` SHALL be
`null`.

`scripts/mutation-incremental.sh` SHALL source `scripts/changed-src.sh`,
group changed production files by `packages/<name>`, and invoke the
per-package runner for each touched published package that has tests.
It SHALL exit 0 without invoking Stryker when no production src files
changed. It SHALL skip a package that has no
`packages/<name>/test/**/*.test.ts` files.

Root `package.json` SHALL define `test:mutation` and
`test:mutation:changed`. Neither SHALL be a step of `scripts.check`.

#### Scenario: mutation-package writes .stryker-package and mutates that package's src
- **WHEN** `scripts/mutation-package.sh` is read
- **THEN** it writes the package directory name to `.stryker-package`
  and invokes Stryker with a `--mutate` glob under `packages/<name>/src`

#### Scenario: mutation include for mock is that package's tests only
- **WHEN** `.stryker-package` contains `mock` and the mutation Vite
  config is loaded
- **THEN** its test include contains `packages/mock/test/**/*.test.ts`
  and does not contain `packages/core/test/**/*.test.ts` as a required
  match for a mock-only run

#### Scenario: mutation include for mysql is that package's tests only
- **WHEN** `.stryker-package` contains `mysql` and the mutation Vite
  config is loaded
- **THEN** its test include contains `packages/mysql/test/**/*.test.ts`
  and its exclude does not contain `packages/mysql/test/**`

#### Scenario: mutation include for core covers sibling in-process tests and drops layout files
- **WHEN** `.stryker-package` contains `core` and the mutation Vite
  config is loaded
- **THEN** its test include covers `packages/*/test/**/*.test.ts`, its
  exclude lists the four core layout files named above, and it excludes
  `packages/mysql/test/**`

#### Scenario: mysql mutation concurrency is 1
- **WHEN** the Stryker configuration used for `mysql` is read
- **THEN** `concurrency` is `1`

#### Scenario: incremental mutation skips when no production src changed
- **WHEN** `scripts/mutation-incremental.sh` is invoked on a tree whose
  `changed_src_files` list is empty
- **THEN** it exits 0 without invoking `stryker`

#### Scenario: test:mutation scripts exist and are not in check
- **WHEN** root `package.json` `scripts` is read
- **THEN** it defines `test:mutation` and `test:mutation:changed`, and
  `scripts.check` equals
  `npm run format:check && npm run lint && npm run typecheck && npm run build && npm test`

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

### Requirement: A zero-mutant Stryker success is a failure
The per-package mutation runner SHALL exit non-zero when Stryker
instruments zero mutants for the requested mutate glob, including the
case where zero files matched.

`scripts/mutation-package.sh` SHALL pass `--mutate` exactly once. The
Stryker CLI parses `--mutate` with a comma splitter and keeps only the
last occurrence, so repeating the flag silently discards every earlier
glob. The single value SHALL be the comma-joined list
`packages/<name>/src/**/*.ts`, `packages/<name>/src/**/*.tsx`,
`!packages/<name>/src/**/*.d.ts`.

#### Scenario: mutating a glob that matches no source fails
- **WHEN** the per-package runner is invoked with a mutate glob that
  matches no `.ts` or `.tsx` file under `packages/*/src`
- **THEN** the process exits non-zero

#### Scenario: duration.ts mutation produces a non-zero mutant count
- **WHEN** Stryker is run against `packages/core/src/duration.ts` with
  the mutation Vite config and `.stryker-package` set to `core`
- **THEN** the JSON report records more than 0 mutants and more than 0
  killed mutants

#### Scenario: the shipped runner instruments and kills mutants for a real package
- **WHEN** `scripts/mutation-package.sh` is invoked end to end with the
  package directory name `sql`
- **THEN** it exits 0 and the JSON report it leaves at
  `reports/mutation/mutation.json` records more than 0 mutants and more
  than 0 killed mutants

#### Scenario: the per-package runner passes one mutate flag
- **WHEN** the non-comment lines of `scripts/mutation-package.sh` are
  scanned for `--mutate`
- **THEN** the flag appears exactly once, and its value joins the
  `*.ts` and `*.tsx` globs for that package's `src` with commas

### Requirement: CRAP scores source functions from istanbul coverage
`scripts/crap-report.js` SHALL exist in the existing `scripts/`
directory. It SHALL implement
`CRAP(m) = comp(m)^2 * (1 - cov(m))^3 + comp(m)` per function, reading
coverage from Istanbul `coverage-final.json` `statementMap` (not v8).
Test paths SHALL be treated as `packages/*/test/**`, repository-root
`test/**`, and `*.test.ts` / `*.spec.ts` files. Patch scoping SHALL look
at `packages/*/src/**/*.ts`.

Root `package.json` SHALL define `crap` and `crap:changed`.
`@vitest/coverage-istanbul` SHALL be a root devDependency. Neither crap
script SHALL be a step of `scripts.check`. Coverage collection SHALL use
the mutation Vite config so `coverage-final.json` keys are
`packages/*/src/**/*.ts` files, not `packages/*/dist/**/*.js`. The
coverage set SHALL include every `packages/*/src/**/*.ts` file with
executable statements whether or not a test imports it, so an untested
source file scores at 0% coverage instead of being absent from the
report.

#### Scenario: crap-report.js lives under the existing scripts directory
- **WHEN** `scripts/` is listed
- **THEN** it contains `crap-report.js` and the P05 files
  `agent-sync-lib.sh`, `sync-agent-skills.sh`, and
  `check-agent-skills.sh`

#### Scenario: crap-report uses istanbul statementMap and packages/*/src
- **WHEN** `scripts/crap-report.js` is read
- **THEN** it contains `statementMap`, `packages/*/src`, and
  `CRAP(m) = comp(m)^2 * (1 - cov(m))^3 + comp(m)`, and it does not
  treat a root `specs/` directory as the test corpus

#### Scenario: crap scripts exist, use istanbul, and are not in check
- **WHEN** root `package.json` is read
- **THEN** `scripts.crap` and `scripts.crap:changed` exist,
  `devDependencies` contains `@vitest/coverage-istanbul`, `scripts.crap`
  names `istanbul` or `vitest.mutation.config.ts`, and `scripts.check`
  does not contain `crap`

#### Scenario: istanbul coverage keys are TypeScript sources
- **WHEN** `npx vitest run --config vitest.mutation.config.ts --coverage`
  is run for package `core` with provider istanbul
- **THEN** `coverage/coverage-final.json` has at least one key whose
  path contains `packages/core/src/` and ends with `.ts`, and has no key
  whose path contains `packages/core/dist/`

#### Scenario: an untested source file is in coverage at 0%
- **WHEN** that same coverage run covers only
  `packages/core/test/unit/duration.test.ts`
- **THEN** `coverage/coverage-final.json` has a key for
  `packages/sql/src/factory.ts`, which that test never imports, and every
  statement hit count under that key is 0

### Requirement: changed-src.sh resolves origin/main and packages/*/src
`scripts/changed-src.sh` SHALL define `resolve_patch_base` that prefers
`origin/main`, then local `main`, and SHALL fail if neither exists. It SHALL
NOT look up `vn/main`, `vn/master`, or `origin/master`. `changed_src_files` SHALL
list production TypeScript under `packages/*/src` (committed, staged,
unstaged, and untracked vs that base) and SHALL exclude
`packages/*/test/**` and `*.test.ts` / `*.spec.ts` files.

#### Scenario: resolve_patch_base prefers origin/main then main
- **WHEN** `scripts/changed-src.sh` is read
- **THEN** `resolve_patch_base` contains `origin/main` and `main`, and
  does not contain `vn/main`, `vn/master`, or `origin/master`

#### Scenario: changed_src_files is packages/*/src, not root src or specs
- **WHEN** `scripts/changed-src.sh` is read
- **THEN** `changed_src_files` names `packages/` and `src`, and does not
  use a pathspec that is exactly `src` at the repository root, and does
  not grep for `/specs/`

### Requirement: Gate-describing harness prose names the real gates
Any tracked markdown file under `.claude/skills/`,
`.harness/blinkers/`, `.claude/agents/`, `.claude/commands/`,
`.opencode/agents/`, `.opencode/commands/`,
`.claude/skills/`, or `.claude/commands/` that tells an agent how to run
the repository-wide quality gate SHALL instruct `npm run check` and SHALL
state that the repository has no git hooks (no husky, no lefthook). It
SHALL NOT claim that there is no `check` script.

It SHALL NOT claim that `package-lock.json` or `.prettierrc` remain
unmapped CI holes.

`.claude/skills/spec-to-ship/SKILL.md` SHALL state that harness markdown
under `.claude/`, `.opencode/`, and `.harness/` is not format-checked or linted by
`npm run check`. It SHALL state that changes there (`.claude/**`, `.opencode/**`, `.harness/**`) still
run the full `check` job in CI, and that that job's `npm test` includes
the suites that invoke `check-agent-skills`. It SHALL NOT contain the
phrase `a later packet` about a markdown or frontmatter linter. It
SHALL NOT instruct inventing a markdown or frontmatter linter.

#### Scenario: existing gate prose uses check and names the missing hooks
- **WHEN** those directories are scanned for markdown that mentions
  running `format:check` together with `lint`, `typecheck`, `build`,
  and `test`, or that mentions there being no `check` script
- **THEN** every such file contains `npm run check` and states that
  there are no git hooks, and none of them claim the `check` script is
  absent

#### Scenario: files that do not describe the repo gate are out of this requirement
- **WHEN** a tracked markdown file in those directories does not
  describe the repository-wide quality gate
- **THEN** this requirement does not constrain it

#### Scenario: gate prose does not claim lockfile or prettier holes
- **WHEN** those directories are scanned for markdown that describes
  the repository-wide quality gate
- **THEN** none of those files claim that `package-lock.json` or
  `.prettierrc` remain unmapped

#### Scenario: spec-to-ship does not defer a markdown linter as a later packet
- **WHEN** `.claude/skills/spec-to-ship/SKILL.md` is read
- **THEN** it does not contain `a later packet`, it states that harness
  markdown is not format-checked or linted by `npm run check`, and it
  states that `.claude/**`, `.opencode/**`, and `.harness/**` still run the workspace-wide
  `check` job whose tests invoke `check-agent-skills`


### Requirement: Blinker ratchet rules are errors in the root ESLint config
Root `.eslintrc.json` SHALL set these rules to `"error"` on the default
(non-override) `rules` map. The seven **ratchet rules** are:

- `complexity` with option `{ "max": 12 }`
- `max-depth` with option `4`
- `max-params` with option `5`
- `max-lines-per-function` with option
  `{ "max": 80, "skipBlankLines": true, "skipComments": true, "IIFEs": true }`
- `@typescript-eslint/no-explicit-any`
- `@typescript-eslint/consistent-type-imports`
- `@typescript-eslint/ban-ts-comment` with option
  `{ "ts-expect-error": "allow-with-description", "ts-ignore": "allow-with-description", "ts-nocheck": "allow-with-description", "ts-check": "allow-with-description" }`

`.eslintrc.json` `overrides` SHALL NOT set any ratchet rule to `"off"`,
`"warn"`, `0`, or `1`, and SHALL NOT replace a ratchet rule's options with
a more lenient max.

This packet SHALL NOT add a file-glob `overrides` entry whose purpose is
to excuse an already-violating file from a ratchet rule.

`consistent-type-imports` violations SHALL be resolved by type-only
imports (`import type`), not by an `eslint-disable` of that rule.

#### Scenario: complexity-budget ESLint rules are errors with pinned options
- **WHEN** root `.eslintrc.json` `rules` is read
- **THEN** `complexity` is error with `max` 12, `max-depth` is error with
  4, `max-params` is error with 5, and `max-lines-per-function` is error
  with `max` 80, `skipBlankLines` true, `skipComments` true, and `IIFEs`
  true

#### Scenario: type-seam ESLint rules are errors with sibling ban-ts-comment options
- **WHEN** root `.eslintrc.json` `rules` is read
- **THEN** `@typescript-eslint/no-explicit-any` and
  `@typescript-eslint/consistent-type-imports` are error, and
  `@typescript-eslint/ban-ts-comment` is error with
  `ts-expect-error`, `ts-ignore`, `ts-nocheck`, and `ts-check` each set
  to `allow-with-description`

#### Scenario: eslintrc overrides do not weaken the ratchet rules
- **WHEN** each entry in root `.eslintrc.json` `overrides` is read
- **THEN** none of those entries sets a ratchet rule to off, warn, 0, or
  1, and none replaces a ratchet rule's options with a more lenient max

### Requirement: Existing ratchet violations use next-line disables with a justification
A tracked TypeScript file under `packages/`, `examples/`, or
repository-root `test/` SHALL NOT contain a file-level or block
`eslint-disable` (a directive that is not `eslint-disable-next-line` and
is not `eslint-disable-line`) that names a ratchet rule.

Each `eslint-disable-next-line` or `eslint-disable-line` that names a
ratchet rule SHALL include a `--` justification with at least one
non-whitespace character after the dashes.

`max-classes-per-file` is not a ratchet rule. An existing file-level
disable of that rule alone MAY remain.

#### Scenario: no file-level eslint-disable of a ratchet rule
- **WHEN** tracked `*.ts` files under `packages/`, `examples/`, and
  repository-root `test/` are scanned for `eslint-disable` directives
- **THEN** no directive that is not `eslint-disable-next-line` and not
  `eslint-disable-line` names `complexity`, `max-depth`, `max-params`,
  `max-lines-per-function`, `@typescript-eslint/no-explicit-any`,
  `@typescript-eslint/consistent-type-imports`, or
  `@typescript-eslint/ban-ts-comment`

#### Scenario: ratchet next-line disables carry a justification
- **WHEN** those same files are scanned for `eslint-disable-next-line`
  and `eslint-disable-line` directives that name a ratchet rule
- **THEN** each such directive contains `--` followed by a non-empty
  justification

### Requirement: New TypeScript for this capability is on the root test and format paths
Tests that encode these scenarios SHALL run as part of the root `npm test`
workspace, and SHALL be included in the root `format:check` glob.

#### Scenario: repo-gate tests are in the Vitest workspace
- **WHEN** `vitest.config.ts` is read
- **THEN** it includes a project that picks up the tests for this capability

#### Scenario: repo-gate TypeScript is format-checked
- **WHEN** the root `format:check` script is read
- **THEN** its glob covers those test files and covers
  `vitest.config.ts` and `vitest.mutation.config.ts`

## Flow

```mermaid
sequenceDiagram
  participant Dev as contributor
  participant CI as ci.yml
  participant Maint as maintainer
  participant Rel as release.yml
  participant Npm as npm registry
  Dev->>CI: pull request (any paths, forks included)
  CI->>CI: npm ci, npm run check on each Node major
  CI->>CI: publish-unpublished.mjs --dry-run
  Maint->>Maint: squash-merge onto main (versions bumped in the PR)
  Maint->>Rel: workflow_dispatch
  Rel->>Rel: npm ci, npm run check
  Rel->>Npm: npm view name@version per package
  alt version not on the registry
    Rel->>Npm: npm publish --provenance (OIDC)
  else already published
    Rel->>Rel: skip
  end
```

```mermaid
sequenceDiagram
  participant Agent as coding agent
  participant Cfg as eslintrc.json
  participant Src as packages and test TypeScript
  participant Lint as npm run lint
  Agent->>Cfg: ratchet rules on at error
  Agent->>Src: next-line disable per existing violation
  Agent->>Lint: npm run lint --max-warnings 0
  alt new breach without a justified disable
    Lint-->>Agent: non-zero
  else in budget, or existing violation excused inline
    Lint-->>Agent: exit 0
  end
```

```mermaid
sequenceDiagram
  participant V as verifier
  participant Inc as mutation-incremental.sh
  participant Pkg as mutation-package.sh
  participant S as stryker
  participant M as vitest.mutation.config.ts
  V->>Inc: npm run test:mutation:changed
  Inc->>Inc: resolve_patch_base origin/main then main
  Inc->>Inc: changed_src_files packages/*/src
  alt no production src changed
    Inc->>V: exit 0
  else per touched package
    Inc->>Pkg: package dir name
    Pkg->>Pkg: write .stryker-package
    Pkg->>S: mutate packages/name/src
    S->>M: configFile related false
    M->>S: alias @hochgi/* to src/index.ts
    S->>Pkg: mutation.json
    alt mutant count is 0
      Pkg->>V: exit non-zero
    else mutants exist
      Pkg->>V: score report
    end
  end
  V->>V: npm run crap:changed via istanbul on src
```

## Decisions (rung recorded)

| Decision | Outcome | Rung |
| --- | --- | --- |
| gitignore narrows `.claude/` rather than deleting the directory | Ignore only `settings.local.json` and `worktrees/` | Ticket |
| Git hooks are not added | Document absence in gate-describing harness prose | Ticket ("document, do not fix here") |
| Tests live at repo-file boundaries, not inside a published package | A Vitest project included from `vitest.config.ts` that reads tracked files | Ticket (this capability is the repo gate) plus write-failing-tests layout does not apply to a non-package |
| No public API / version bump | Root `package.json` is private; no package `src/` change | Source |
| One GitHub Actions gate for every PR, no path filtering | A public repo takes fork PRs; the whole gate is ~1 minute, so per-path jobs bought nothing but holes | Repository going public |
| Release is a manual `workflow_dispatch` that publishes whatever version is not on npm yet | Merging never publishes; a partial failure is fixed by re-running | Repository going public |
| npm trusted publishing (OIDC) with an `NPM_TOKEN` fallback for first publish | A package cannot have a trusted publisher until it exists on the registry | npm documentation |
| `ban-ts-comment` options | Pin a sibling repository's shared `eslint-config`: `allow-with-description` for `ts-expect-error`, `ts-ignore`, `ts-nocheck`, `ts-check`. `"ts-expect-error": true` is not used | Sibling + re-measure (RD-24150) |
| `max-lines-per-function` skip flags | `{ max: 80, skipBlankLines: true, skipComments: true, IIFEs: true }` as in a sibling repository's shared eslint-config | Sibling + ticket + re-measure (RD-24150) |
| Ratchet via next-line disables, not file-glob `overrides` | New violations in an already-excused file still fail lint unless a new visible disable is added | Ticket (RD-24150) |
| Convert `pg-sequelize/src/dialect.ts` file-level `no-explicit-any` disable to next-line | File-level disable of a ratchet rule would let new `any`s slip in. `max-classes-per-file` on that same comment is not a ratchet rule and may stay file-level | Ticket (RD-24150) |
| Autofix `consistent-type-imports` rather than disable | Ticket: all four `--fix-dry-run` confirmed | Ticket + re-measure (RD-24150) |
| Do not extract `handleList` (complexity 26) | Superseded by P10 (RD-24151): `handleList` is extracted to complexity ≤ 12 and the P09 next-line disable is gone | Ticket (P10) |
| Root `test/` is in the ratchet | `npm run lint` starts with `eslint test vitest.config.ts vitest.mutation.config.ts` | Source (`package.json` `scripts.lint`) + re-measure (RD-24150) |
| Mutation-only Vite aliases `@hochgi/*` → `packages/*/src/index.ts`; `npm test` keeps validating `dist/` | Spike: poisoning `duration.ts` failed mutation vitest and passed workspace vitest | Spike measurement + ticket (RD-24153) |
| Replace `vitest.workspace.ts` / `defineWorkspace` with `vitest.config.ts` `test.projects` | With the workspace file present, `--config vitest.mutation.config.ts` still loaded dist | Spike measurement + ticket (Vitest 3.2 deprecation) |
| Scope tests via mutation config include / `.stryker-package`, not Stryker `vitest.dir` | Stryker 10 passes `dir` as top-level `createVitest` option; Vitest 3.2.7 treats that as Vite cache dir | Spike measurement |
| `vitest.related: false` | Tests import by package name, not by file path | Ticket + source |
| Core mutation include is all in-process package tests, minus mysql and four layout files | `probe-engine.ts` scored 0% killed against core's 18 remaining tests | Spike measurement |
| `concurrency: 1` only for mysql; mysql include is that package's tests and is not excluded | Only mysql starts Testcontainers; Vitest exclude wins over include | Source + Bugbot on RD-24153 |
| Istanbul, not v8; `thresholds.break: null`; not a step of `npm run check` | Coverage keys are `packages/*/src/**/*.ts`; P00 pinned the five-step check chain | Spike + source (`ci-gate.md`) |
| `coverage.include: ['packages/*/src/**/*.ts']` in the mutation config | Vitest 4 removed `coverage.all`; without an include, untested src files dropped out of `coverage-final.json` and the full `npm run crap` report stopped flagging them | Source (`crap-report.js` scores every coverage key) + Vitest 3 precedent |
| `changed-src.sh` prefers `origin/main` then `main`; pathspec `packages/*/src` | Ticket named those two bugs | Ticket |
| One comma-joined `--mutate`, not three `--mutate` flags | Stryker 10 parses `--mutate` with a comma splitter and keeps only the last occurrence, so three flags collapsed to the bare `!*.d.ts` negation and every package instrumented 0 mutants | Measurement (RD-24255): shipped runner on `sql` went from `Instrumented 0 source file(s) with 0 mutant(s)` (exit 1) to `Instrumented 3 source file(s) with 49 mutant(s)`, 15 killed; `--mutate "packages/sql/src/**/*.ts,!packages/sql/src/**/factory.ts"` instrumented 2 files, so a negation inside the comma list is still honoured |
| Per-project timeouts via `test.projects` in the mutation config | Not done. This capability forbids `test.projects` there (stryker-js#6192); one flat project takes the longest timeout its scoped packages declare instead | Source (the stryker-js#6192 row under Out of scope) |
| Read each package's timeouts from its own `vite.config.ts` rather than hard-code 120 s in the mutation config | The package config stays the one place a package's timeouts live, and a mock or core mutation run does not wait 120 s on every hung mutant | Source (`packages/mysql/vite.config.ts`) + measurement: loading all 14 package configs takes about 0.3 s |
| PGlite timeouts live in each PGlite package's `vite.config.ts`, not as a floor in the mutation config | `npm test` boots the same PGlite and is just as exposed under load | Source (the tests boot PGlite inside tests and hooks) |
| PGlite timeout is 60 s | The slowest PGlite test took 17 s in a CRAP run throttled to background QoS (`taskpolicy -b`), against 3.4 s on an idle machine; 30 s left under 2× headroom. A genuinely hung PGlite test now fails after 60 s instead of 5 s | Measurement: under the same throttle the old config failed all 15 PGlite files (14 `Test timed out in 5000ms`, 9 `Hook timed out in 10000ms`) and the new one passed 58 of 58 files |
| Docker requirement is an opt-in variable the scripts set, not a default | `npm test` must still pass on a machine without Docker | Source (mysql test headers: "skipped via `describe.skipIf` when Docker is not reachable") |
| Core mutation runs take the PGlite packages' 60 s | A core run executes every in-process package's tests, PGlite ones included, so it needs their allowance. A core mutant that hangs an awaited promise now fails after up to 60 s instead of 5 s (Stryker's own per-mutant timeout, `timeoutMS` 60 s plus 1.5× the covering tests' time, is the same order) | Source (`mutationTestGlobs`, `stryker.config.mjs`) |
| `test:mutation:changed` stops at mysql when Docker is unreachable | `mutation-incremental.sh` already runs each package under `set -e` and stops at the first runner that fails, so the packages after mysql are not mutated. A run that silently scored mysql against no tests was worse | Source (`scripts/mutation-incremental.sh`) |
| One probe module, `packages/mysql/test/integration/docker.ts`, shared by both files | The two files carried copies of the same probe; the variable and the timeout now live in one place | Source |
| Probe allows 30 s instead of 5 s | A loaded Docker Desktop can take more than 5 s; an unreachable daemon or a missing binary fails fast anyway, so only a hung daemon pays the longer wait | Measurement (`docker info` ≈ 0.1 s idle) |
| Which projects are checked | Every entry in root `vitest.config.ts` `test.projects`, which is the full set `npm test` runs. Today these are 20 directories, each with a `vite.config.ts` | Source ("Vitest projects live in vitest.config.ts") |
| Which config file is read | The one Vitest 5 picks for a directory entry: `vitest.config.*` before `vite.config.*`, extensions in Vitest's order. A library package that keeps `vite.config.ts` for its build and adds `vitest.config.ts` for tests would otherwise be read from the wrong file, and pass silently. The name and extension lists are copied, because Vitest exports them only from a hashed internal chunk | Source (Vitest 5.1.2 `CONFIG_NAMES` and `CONFIG_EXTENSIONS`, used by its directory resolution) |
| Require an explicit `typecheck.tsconfig` rather than model `tsc`'s search for the nearest `tsconfig.json` | Required. Unset, Vitest passes no `-p`, and the nearest `tsconfig.json` in every package here is the build config, which excludes `test/` | Requested (follow-up to hochgi/test-kit#55 and hochgi/test-kit#56) + source (Vitest 5.1.2 typechecker `spawn`) |
| Coverage means "a root file of the tsconfig", not "reachable from one" | Root files only. Type-test files are not imported by anything, so a type test that is only reachable is not a case that comes up. Root files are the conservative reading | Source (Vitest compiles exactly the `-p` project) |
| A typecheck include that matches no file is rejected | Rejected. A mistyped include runs no type tests, and Vitest still reports the project green, which is the same silent pass this guard exists to stop | Requested (the type tests must actually compile) |
| Static check through the TypeScript config parser and a glob, not an end-to-end canary run of `vitest --typecheck` | Static. A canary file inside a package races the parallel `npm test` run of that package. A temporary fixture outside the workspace cannot resolve `vitest` or `expect-type`. The static check needs no `tsc` run, so it is fast | Measurement (the canary proof in hochgi/test-kit#56) + mechanism |
| Fixture scenarios beside the repository scenario | Included. On a repository where every project passes, the repository scenario alone cannot show that the check rejects anything. One fixture is a whole workspace, so the walk over `test.projects` that the repository scenario relies on is itself shown to reject a project. Without it, phase 5 hand-mutations that dropped every rejection, or skipped the first entry, passed every test | Mechanism + measurement (phase 5) |
| Globbing uses Node's `fs.globSync` with a glob-pattern `exclude`, not `tinyglobby` | `tinyglobby` (Vitest's own globber) is only hoisted through `vitest`, not a declared root devDependency. A glob-pattern `exclude` needs Node 22.14+. Vitest 5's own `engines` is `^22.12.0 \|\| ^24.0.0 \|\| >=26.0.0`, so the only Node where `npm test` runs but this check cannot is 22.12 to 22.13. There the check throws a `TypeError`, so it cannot pass silently. CI's `node-version: 22` resolves to the latest 22.x | Source (root `package.json`, `.github/workflows/ci.yml`) + Node changelog |
| Vitest's defaults come from `vitest/config` `configDefaults` | Read, not copied. A Vitest upgrade that changes the default typecheck include moves the check with it | Source (`configDefaults.typecheck`) |

## Out of scope (deferred)

| Item | Consequence of deferring |
| --- | --- |
| Adding husky/lefthook/`prepare` / setting `core.hooksPath` | Agents and humans can still push without running `check`; GitHub Actions plus `npm run check` remain the only gates |
| Extract `dispatch` in `packages/s3/src/s3-client/in-memory-backing.ts` (complexity 14) | It stays behind `eslint-disable-next-line complexity -- existing function over the published budget; extract on next touch` until that method is edited |
| Extracting the other complexity-13 functions (`recordCallImpl` × 2, `createProbedSequelizeAdapter`, repo-root test helpers) | They stay behind next-line disables until a later touch extracts them |
| Turning on other currently-off rules (`no-empty-object-type`, `no-empty-function`, `no-namespace`, `no-empty-pattern`) | Those stays-off are not this packet's ratchet |
| Replacing remaining `any` type-seam escapes with `unknown` | The 12-no-escape-hatches blinker still forbids *new* `any`; existing ones are justified inline |
| Adding mutation or CRAP to the five-step `npm run check` | `npm run check` stays fast; phase 5 runs the extra scripts |
| A CI job that runs Stryker / a non-null `thresholds.break` | CI still only runs `npm run check`; a PR can merge with un-run mutation unless the verifier ran it |
| Mutating `examples/grpc-client` or `pglite-driver` (no tests) | Those trees are not scored |
| Killing the genuine `duration.ts` `<` vs `<=` survivors | Score is not 100%; the skill says hand-apply survivors |
| Fixing open stryker-js#6192 | Single-project mutation config avoids the reported projects repro; survivors are still hand-checked |
| Requiring Docker in `npm run crap` | The whole-repo report still scores mysql `src` as uncovered on a machine without Docker |
| A timeout multiplier for instrumented runs | A package whose tests pass close to their own timeout under `npm test` can still time out under Stryker or istanbul; raise that package's own timeout |
| Checking that `test.include` and `typecheck.include` do not overlap | A `*.test.ts` file matched by both would also be type-checked. Neither core nor mock overlaps today |
| Checking `typecheck.checker`, `typecheck.build` or `typecheck.allowJs` | No project sets them. A project that sets `typecheck.build` passes `--build` without `-p`, and this check would not model it |
| `test.projects` entries that are not a directory: inline config objects, globs such as `packages/*`, or paths to a config file | Every entry today is a directory. An inline object fails the repository scenario as a non-string entry. A glob or a file path fails it because it does not name an existing directory. Either way it fails loudly rather than being skipped |
| Type tests under a dot-directory (for example `test/.cache/x.test-d.ts`) | Vitest globs with `dot: true`, but Node's glob has no `dot` option and skips dot-directories. The check would not count such a file, so one left out of the tsconfig would pass. No type test lives under a dot-directory today |
| Type tests reached through a symlinked directory (for example `test/types/linked -> ../../shared-types`) | Vitest's globber follows symlinked directories under `**`; Node's glob does not. The check would not count such a file, so one left out of the tsconfig would pass, and a project whose only type tests sit there would be rejected as "no file matched". No type test sits behind a symlink today |
| Projects that set `test.dir` or `root` | Vitest 5 matches the typecheck include against `test.dir` (else `root`), and resolves `typecheck.tsconfig` against `root`. The check uses the project directory for both. No typecheck project sets either today. One that did would most likely be rejected (no file matched, or extra files named), rather than pass silently |

## Acceptance mapping

1. Root `package.json` has `scripts.check` running `format:check`, `lint`, `typecheck`, `build`, `test` in order with `&&`.
2. `.github/workflows/ci.yml` runs on every pull request and on `main` with no path filter, runs `npm run check` after `npm ci` on a Node matrix that includes the `engines` minimum, holds no secret, and dry-runs the release; `.circleci/` does not exist.
3. `.claude/launch.json` does not exist.
4. If `.claude/settings.local.json` exists, it lacks the forbidden push/PR/cross-repo-read grants.
5. `.gitignore` ignores `.claude/settings.local.json` and `.claude/worktrees/` and does not ignore `.claude/` wholesale; it also ignores `.stryker-tmp`, `reports/mutation`, `coverage`, `stryker.log`, and `.stryker-package`.
6. `.github/workflows/release.yml` runs only on `workflow_dispatch`, runs `npm run check` before `publish-unpublished.mjs`, uses `id-token: write` in the `npm` environment, and names no secret but `NPM_TOKEN`.
7. Root `LICENSE` is MIT; every published package is `MIT`, `publishConfig` `{ access: public, provenance: true }`, ships `LICENSE`; no root `.npmrc`.
8. (removed: CircleCI grpc-client mapping; every PR runs the whole gate, which includes `examples/grpc-client`.)
9. (removed: CircleCI grpc-client workflow.)
10. (removed: CircleCI per-package mappings.)
11. Gate-describing harness markdown, if any, says `npm run check` and that there are no git hooks, and does not claim `package-lock.json` or `.prettierrc` remain unmapped.
12. The tests for these scenarios run under root `npm test` and are in the root `format:check` glob.
13. `.claude/skills/spec-to-ship/SKILL.md` contains no `a later packet` about a markdown linter, states that harness markdown under `.claude/`, `.opencode/`, and `.harness/` is not format-checked or linted by `npm run check`, and states that those paths still run the workspace-wide `check` job whose `npm test` invokes `check-agent-skills`.
14. Root `.eslintrc.json` `rules` has `complexity` error `{ max: 12 }`, `max-depth` error `4`, `max-params` error `5`, `max-lines-per-function` error `{ max: 80, skipBlankLines: true, skipComments: true, IIFEs: true }`.
15. Root `.eslintrc.json` `rules` has `@typescript-eslint/no-explicit-any` error, `@typescript-eslint/consistent-type-imports` error, and `@typescript-eslint/ban-ts-comment` error with the four directives set to `allow-with-description`.
16. No `.eslintrc.json` `overrides` entry turns a ratchet rule off/warn or loosens its max.
17. No tracked `packages/` / `examples/` / repo-root `test/` `*.ts` file has a file-level or block `eslint-disable` of a ratchet rule.
18. Every next-line or same-line disable of a ratchet rule in those files includes `--` plus a non-empty justification.
19. `npm run lint` exits 0 with the ratchet on (`--max-warnings 0`). There are still no git hooks.
20. `vitest.workspace.ts` is gone; `vitest.config.ts` has `test.projects`; `vitest.mutation.config.ts` aliases `@hochgi/*` to `src/index.ts`.
21. `test:mutation` / `test:mutation:changed` / `crap` / `crap:changed` exist and are not steps of `scripts.check`; a zero-mutant Stryker success exits non-zero.
22. Mysql mutation include is `packages/mysql/test/**/*.test.ts` and that glob is not excluded; core mutation still excludes mysql tests.
23. `scripts/mutation-package.sh` passes `--mutate` exactly once with the comma-joined `*.ts` / `*.tsx` / `!*.d.ts` globs, and running the shipped runner end to end against `sql` exits 0 with more than 0 mutants and more than 0 killed.
24. A mutation-config istanbul coverage run of `duration.test.ts` alone has a `packages/sql/src/factory.ts` key with every statement hit count 0.
25. Loading `vitest.mutation.config.ts` with `.stryker-package` = `mysql` gives the `testTimeout` and `hookTimeout` that `packages/mysql/vite.config.ts` declares.
26. With `.stryker-package` absent, both equal the longest value any `packages/*/vite.config.ts` declares.
27. With `.stryker-package` = `core`, both equal the longest that any package other than `mysql` declares.
28. With `.stryker-package` = `mock`, both are unset.
29. The five PGlite-backed packages' configs each declare both at 60 000 or more.
30. A mysql integration run under the mutation config, with a failing `docker` on `PATH`, exits non-zero with both files failing to load on an error naming `TEST_KIT_REQUIRE_DOCKER` when that variable is `1`, and exits 0 with every test skipped when it is unset.
31. `scripts/mutation-package.sh` hands Stryker `TEST_KIT_REQUIRE_DOCKER=1` for `mysql` only.
32. `scripts/crap-changed.sh` hands the coverage run `TEST_KIT_REQUIRE_DOCKER=1` only when the changed src includes `packages/mysql/src/`.
33. Root `scripts.crap` does not name `TEST_KIT_REQUIRE_DOCKER`.
34. Typecheck guard: Loading every `test.projects` entry and running the check rejects none, and at least one project enables typecheck.
35. Typecheck guard: A fixture workspace listing `a`, `b`, `c` reports entries `[a, b, c]`, typecheck entries exactly `[a, b]`, and the single rejection `a` with the reason "`typecheck.tsconfig` unset". `c` has no config file.
36. Typecheck guard: A fixture whose `vitest.config.ts` enables typecheck without `typecheck.tsconfig`, beside a `vite.config.ts` without typecheck, is rejected with the reason "`typecheck.tsconfig` unset".
37. Typecheck guard: A fixture that enables typecheck without `typecheck.tsconfig` is rejected with the reason "`typecheck.tsconfig` unset".
38. Typecheck guard: A fixture whose tsconfig includes `src/**/*.ts` only is rejected, naming `test/types/a.test-d.ts`.
39. Typecheck guard: A fixture with no `typecheck.include` is rejected, naming `test/b.test-d.ts` (Vitest's default include matched it).
40. Typecheck guard: A fixture whose `typecheck.tsconfig` names no file is rejected, naming `./test/types/tsconfig.json`.
41. Typecheck guard: A fixture whose typecheck exclude matches the one type test its tsconfig leaves out is not rejected.
42. Typecheck guard: A fixture whose typecheck include matches no file is rejected with the reason "no file matched".
43. Typecheck guard: A fixture that does not enable typecheck is not rejected.
44. Typecheck guard: A fixture whose `test/types/tsconfig.json` includes `./**/*.ts` is not rejected.

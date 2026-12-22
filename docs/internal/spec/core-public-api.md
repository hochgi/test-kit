# Core public API

Current truth for the published surface of `@hochgi/test-kit` and the shape of
the workspace package graph. One file, not a pile of packet histories: if you
want to know what the library exports and how the 14 packages depend on each
other today, this is the file.

Folded from the P02–P03 delta (RD-24143, RD-24144), preserved at
`docs/internal/archive/2026-09-07-P02-P03-rig-rename/delta.md`. Later deltas
that changed a requirement here are named in that requirement.

## Requirements

### Requirement: The lifecycle owner is named Rig
`@hochgi/test-kit` SHALL export the lifecycle owner of probes and adapters
under the name `Rig`, created by `createRig`. The published names SHALL be:

| exported name | kind |
| --- | --- |
| `Rig` | interface |
| `RigRef` | interface |
| `RigExpectations` | interface |
| `CreateRigOptions` | interface |
| `createRig` | function |

The source of the lifecycle owner SHALL live at `packages/core/src/rig.ts`.
`RigRef` is forward-declared in `packages/core/src/types.ts` to avoid a circular
import, and is exported from there.

No alias, re-export, or deprecation shim for the former `Harness`, `HarnessRef`,
`HarnessExpectations`, `CreateHarnessOptions` or `createHarness` names SHALL be
published. Those names SHALL be absent from the built type declarations.

#### Scenario: Rig surface is exported
- **WHEN** `@hochgi/test-kit` is imported
- **THEN** `createRig` is a callable export and `Rig`, `RigRef`,
  `RigExpectations` and `CreateRigOptions` are exported types

#### Scenario: the former Harness names are gone
- **WHEN** the built declarations of `@hochgi/test-kit` are read
- **THEN** none of the five former names appears as an exported name

### Requirement: The injection option key is `harness`
The factory option through which a rig is injected SHALL be spelled `harness`.
`CreateProbed*Options.harness` on the 11 domain factories SHALL be typed `Rig`;
on core (`ProbeRootConfig`, `StreamProbeRootConfig`) and on `mock`'s two
factories it SHALL be typed `RigRef` and SHALL be optional.

Correct usage therefore reads `createProbedSqlAdapter({ harness: rig, driver })`
— `Rig` is the type, `harness` is the key. This asymmetry is deliberate; see
`docs/adr/0001-rename-the-lifecycle-owner-to-rig-and-ship-2-0-0.md`.

#### Scenario: option key is `harness`, not `rig`
- **WHEN** a probed adapter is constructed by any domain factory
- **THEN** it accepts the rig under the property name `harness`, and no factory
  accepts a `rig` option key

### Requirement: Two harness-named values keep their names
The public string-literal union `origin: 'harness' | 'user'` on `RuleEntry` and
`StreamRuleEntry` SHALL keep `'harness'`. The error factory
`errors.harnessClosed()` SHALL keep its name, and its message texts SHALL remain
verbatim:

- `Harness is closed.`
- `Harness closed with ${n} unsettled waiter(s).`
- `realClock cannot advance time. Configure the harness with a fake clock to use clock.advance().`
- `Test exceeded the harness safety timeout (${ms}ms wall-clock). …`

These are observable *values*, not exported names. Consumers assert on them at
runtime, where a rename fails silently rather than at compile time.

#### Scenario: observable harness-named values are unchanged
- **WHEN** a rule entry's `origin` is read, or a closed rig is operated on
- **THEN** the origin tag is `'harness'` and the error messages are the texts
  above

### Requirement: Rig lifecycle behaviour
A `Rig` SHALL behave as follows:

- `attach(x)` accepts either a probed adapter (`ProbedAdapter`) or a
  lifecycle-only resource (`ProbedResource`: `reset()` + `close()`, with no
  `adapter` or `probe`), or a promise of either, and returns what it was given
  (or a promise resolving to it). Its signatures are:

  ```ts
  attach<T extends ProbedAdapter<unknown, unknown> | ProbedResource>(adapter: T): T;
  attach<T extends ProbedAdapter<unknown, unknown> | ProbedResource>(adapter: Promise<T>): Promise<T>;
  ```

  A resource is reset and closed exactly like an adapter (registration order
  for `reset`, reverse for `close`); it has no probe to reset.
- `reset()` clears call history and **user-installed** rules on every attached
  probe. Rig-installed default rules (origin `'harness'`, e.g. a backed
  adapter's default forward) are **retained** — `resetProbe` removes them only
  when passed `{ includeDefaults: true }`, which `rig.reset()` does not do.
  `reset({ keepRules: true })` clears only call history and preserves
  user-installed rules as well. Adapters implementing `reset()` are reset in
  registration order; `reset()` is **fail-fast** — if an adapter's `reset()`
  rejects, `rig.reset()` rejects immediately and neither that adapter's probe
  nor any later adapter is reset. This is deliberately unlike `close()`, which
  continues past adapter errors.
- `close()` closes every attached adapter in **reverse** registration order, and
  does not fail on adapter errors.
- After close, `attach` SHALL **throw synchronously** with
  `Harness is closed.` — including when a promise is passed after close — and
  `reset()` SHALL reject with the same message. A promise attached *before*
  close rejects asynchronously when it resolves after close. `close()` itself
  SHALL be **idempotent** — calling it again returns without error.

Rung (GH-33): user decision. `attach` widened in core 2.1.0 so that
`rig.attach(serveS3(...))` (an endpoint with no probe) type-checks. The
change is type-only: every 2.0.x call site and every hand-written `Rig`
implementation still compiles (checked with `tsc --strict`, TS 5.8). Delta
preserved at `docs/internal/archive/2026-12-09-GH-33-s3-serve-presigned/delta.md`.

#### Scenario: operations after close
- **WHEN** `close()` has been called and `attach`, `reset` and `close` are each
  called again
- **THEN** `attach` throws `Harness is closed.` synchronously, `reset` rejects
  with `Harness is closed.`, and `close` returns without error

#### Scenario: a lifecycle-only resource is attached, reset and closed
- **GIVEN** `const r = rig.attach({ url: 'x', reset: spyR, close: spyC })`
- **THEN** it type-checks, `r.url` is typed `string`, and `r` is the given object
- **AND** `await rig.reset()` calls `spyR` once, and `await rig.close()` calls `spyC` once

#### Scenario: a promised resource is attached
- **WHEN** `await rig.attach(Promise.resolve({ reset, close }))`
- **THEN** it resolves to that object and `rig.close()` closes it

#### Scenario: something that is neither does not type-check
- **WHEN** `rig.attach({ url: 'x' })` is written
- **THEN** `tsc` reports an error (asserted with `@ts-expect-error`)

#### Scenario: a 2.0-style hand-written Rig still assigns to Rig
- **WHEN** an object whose `attach` is typed
  `<T extends ProbedAdapter<unknown, unknown>>(a: T | Promise<T>) => …` (with the
  other `Rig` members) is assigned to a `Rig`-typed variable
- **THEN** it type-checks

### Requirement: sinonFakeClock accepts @sinonjs/fake-timers clocks
`@hochgi/test-kit` SHALL export `SinonFakeTimers` with exactly this shape:

```ts
export interface SinonFakeTimers {
    readonly now: number;
    tick(ms: number): void;
    tickAsync(ms: number): Promise<unknown>;
}
```

`sinonFakeClock(timers)` SHALL type-check under `tsc --strict` against the
published declarations (`dist/index.d.ts`), and its result SHALL be typed
`Clock`, when `timers` is any clock `@sinonjs/fake-timers` (the major in the root
`devDependencies`, with its bundled types) returns from `install()`,
`install({ now })`, `withGlobal(globalThis).install()`, `createClock()` or
`withGlobal(globalThis).createClock()`.

A hand-written stub that fit the 2.1.1 interface SHALL still fit it. An object
without `now` or without `tickAsync` SHALL NOT be accepted.

The doc comment on `SinonFakeTimers` SHALL say three things: it is the
structural subset of a `@sinonjs/fake-timers` clock that `sinonFakeClock`
accepts; `sinonFakeClock` reads `now` and calls `tickAsync`, ignoring its result;
and `tick` is part of the type but is not called.

Rung (hochgi/test-kit#55): source and docs.
- **Source.** `sinonFakeClock` in `packages/core/src/clock.ts` reads only `now`
  and `tickAsync`, and awaits `tickAsync` without using its value.
- **Docs.** `docs/api-surface.md`, `docs/concepts.md`, `packages/mock/README.md`
  and the `autoDetectClock` doc comment promise the `install()` call.
- **History.** Up to 2.1.1, `tickAsync` was declared `Promise<void>`. Every
  fake-timers clock returns `Promise<number>`, so the documented
  `sinonFakeClock(FakeTimers.install())` never compiled.
- **`Promise<unknown>`.** It accepts both real clocks and `async tickAsync() {}`
  stubs.
- **`tick` is kept.** `sinonFakeClock` never calls it, but removing it would
  break object literals annotated `SinonFakeTimers` that still set it, and that
  is not a patch.
- **What 2.1.2 can break.** A `tickAsync` result read through a
  `SinonFakeTimers`-typed value and passed into a `void` or `Promise<void>` slot
  now fails with TS2322. On 2.1.1 such a value could only be a stub or a cast.

The type tests import `@hochgi/test-kit`, so they check the published `.d.ts`
(precedent: `rig-attach.test-d.ts`). Delta preserved at
`docs/internal/archive/2026-12-15-core-sinon-fake-clock-types/delta.md`.

#### Scenario: SinonFakeTimers has exactly the specified shape
- **WHEN** `SinonFakeTimers` is compared with the interface above
- **THEN** the two are the same type (`expectTypeOf(...).toEqualTypeOf`): a
  dropped `readonly`, a dropped `tick`, or a `tickAsync` typed
  `Promise<number | void>` fails it

#### Scenario: every fake-timers clock is accepted
- **WHEN** `sinonFakeClock(c)` is written for `c` returned by each of
  `FakeTimers.install()`, `FakeTimers.install({ now: 0 })`,
  `FakeTimers.withGlobal(globalThis).install()`, `FakeTimers.createClock()` and
  `FakeTimers.withGlobal(globalThis).createClock()`
- **THEN** each call type-checks, and each result is typed `Clock`

#### Scenario: a 2.1.1-style stub still fits
- **WHEN** `{ now: 0, tick() {}, async tickAsync() {} }` is assigned to a
  `SinonFakeTimers`-typed variable and passed to `sinonFakeClock`
- **THEN** it type-checks

#### Scenario: an object missing now or tickAsync is rejected
- **WHEN** `sinonFakeClock` is passed `{ tick() {}, async tickAsync() {} }`, and
  separately `{ now: 0, tick() {} }`
- **THEN** `tsc` reports an error for each (asserted with `@ts-expect-error`)

### Requirement: sinonFakeClock drives the clock it is given
`sinonFakeClock(timers)` SHALL return a `Clock` with these properties:
- `now()` returns `timers.now` at the time of each call.
- `advance(d)` advances `timers` by `d.milliseconds` with `tickAsync`, and
  resolves after every timer due in that window has run.
- A promise that a timer callback starts gets to settle before the next due
  timer runs.

It SHALL NOT install or uninstall `timers`.

Rung (hochgi/test-kit#55): source and docs.
- **Source.** `clock.ts` was unchanged by #55.
- **Docs.** `docs/api-surface.md` says the clock "takes ownership of advancing it
  but does not install or uninstall it".
- **Tests.** These are characterisation tests. The behaviour predates 2.1.2, and
  #55 gave it its first tests, which run against the real
  `@sinonjs/fake-timers`.
- **Clock setup.** The tests use `createClock()`, which touches no globals. The
  exception is the documented `install()` call, which fakes only `setTimeout`
  and `Date` and is uninstalled by the test.

#### Scenario: now() reads the clock on every call
- **GIVEN** `const timers = FakeTimers.createClock(1000)` and
  `const clock = sinonFakeClock(timers)`
- **THEN** `clock.now()` is `1000`
- **AND** after `timers.tick(50)`, `clock.now()` is `1050`

#### Scenario: advance() runs the timers due in the window
- **GIVEN** `const timers = FakeTimers.createClock(0)`, `sinonFakeClock(timers)`
  as `clock`, and a callback scheduled with `timers.setTimeout(cb, 100)`
- **WHEN** `await clock.advance(milliseconds(99))`
- **THEN** `cb` has not run
- **AND** **WHEN** `await clock.advance(milliseconds(1))`, `cb` has run once and
  `clock.now()` is `100`

#### Scenario: a timer's promise settles before the next timer runs
- **GIVEN** a `FakeTimers.createClock(0)` clock wrapped as `clock`, a timer at
  10 ms whose callback awaits a resolved promise and then records `'first'`, and
  a timer at 20 ms that records `'second'`
- **WHEN** `await clock.advance(milliseconds(20))`
- **THEN** the records are exactly `['first', 'second']`

#### Scenario: the documented install() call drives a rig
- **GIVEN** `const timers = FakeTimers.install({ now: 0, toFake: ['setTimeout', 'Date'] })`
  and `const rig = createRig({ clock: sinonFakeClock(timers) })`
- **WHEN** a callback is scheduled with the global `setTimeout(cb, 100)` and
  `await rig.clock.advance(milliseconds(100))` runs
- **THEN** `cb` has run once, and `rig.clock.now()` and `Date.now()` are both
  `100`
- **AND** the global `setTimeout` is still the fake one after `advance` and
  after `await rig.close()` (the clock did not uninstall it); the test then
  calls `timers.uninstall()` itself

### Requirement: Core type tests are compiled by npm test
`packages/core`'s Vitest project SHALL compile every
`packages/core/test/types/**/*.ts` file with `tsc` when it runs. A failing
`expectTypeOf`, a type error, or an unused `@ts-expect-error` in those files
therefore fails `npm test`. The compile SHALL use the repository's base compiler
options (`tsconfig.base.json`: `strict`, `moduleResolution: Bundler`). It SHALL
resolve `@hochgi/test-kit` to the published declarations in
`packages/core/dist`, as a consumer would. It SHALL NOT change what
`npm run typecheck` (`tsc --build`) or the package build compile.

Rung (hochgi/test-kit#55): source.
- **Intent.** `packages/core/vite.config.ts` enables `typecheck` for
  `test/types/**/*.ts`, so those files are meant to be checked.
- **Mechanism.** Vitest compiles only what `typecheck.tsconfig` includes. Before
  2.1.2 that option was unset, so `tsc` used the package `tsconfig.json`, which
  covers `src/` only. `test/types/*.test-d.ts` then passed whatever they
  asserted.
- **Fix.** `typecheck.tsconfig` now points at
  `packages/core/test/types/tsconfig.json`, which carries the base options with
  emit off and is not composite.
- **Trade-off.** `vitest run --project core` no longer type-checks
  `packages/core/src` as a side effect. `npm run typecheck` still covers `src` in
  `npm run check` and CI.

#### Scenario: a false type assertion fails the core project
- **GIVEN** a type test in `packages/core/test/types/` that does not hold (for
  example, the "every fake-timers clock is accepted" test run against the 2.1.1
  `SinonFakeTimers`, whose `tickAsync` returns `Promise<void>`)
- **WHEN** `npx vitest run --project core` runs (after `npm run build`)
- **THEN** it reports `TypeCheckError` test failures in that file and exits
  non-zero. Vitest counts in-test type errors as failed tests; its `Type Errors`
  summary line covers only errors outside tests, so that line is not the
  evidence
- **AND** when every assertion holds, every test in that file passes, and the
  run exits zero

### Requirement: Every workspace package is on its family's major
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

Rung (P15, hochgi/test-kit#64): requested (P15 §4, user-approved), plus
source. All five PGlite-family packages went from 2.1.0 to 3.0.0; core and
the other eight did not move, and the pg-* packages stay on core `^2.0.0`.
This replaces "Every workspace package is on major version 2" (from P02–P03),
which `packages/core/test/unit/package-graph.test.ts` enforced for all 14
packages until P15 replaced its "all manifests are on major 2" scenario.
Delta preserved at `docs/internal/archive/2026-12-22-P15-pglite-0.6/delta.md`;
the family's own requirements are in `pglite-driver.md`.

#### Scenario: manifests are on their family's major
- **WHEN** every `packages/*/package.json` is parsed
- **THEN** there are 14, each `version` is a valid `x.y.z`, the five PGlite-family packages are on major `3`, the other nine are on major `2`, and none is on `1.x`

### Requirement: Core is a peer dependency of every sibling that needs it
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

Rung (P15): requested (P15 §4, user-approved). The pg-* packages keep core at
`^2.0.0` and take the driver at `^3.0.0`. Before P15 the driver range was
`^2.1.0`, floored by GH-30 because 2.0.x silently ignores `loadDataDir`.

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

### Requirement: The two senses of "harness" stay separated
"Harness" names two unrelated things in this repository: the library's former
lifecycle owner (now `Rig`), and the industry term for the agent pipeline, which
this repo installs on itself. The agent sense SHALL remain spelled "harness" and
SHALL NOT be renamed. It is confined to:

```
.harness/
test/ci-gate/, test/docs-truth/, test/harness-scaffold/, test/harness-prose/
scripts/*agent-skills*
.claude/, .cursor/, .opencode/
docs/internal/spec/harness-scaffold.md, docs/internal/spec/harness-prose.md
docs/internal/archive/**
```

Renaming any of those breaks `check-agent-skills` and destroys the distinction.
Rule of thumb: the library sense lives in `packages/` and `examples/`; the agent
sense lives everywhere else.

#### Scenario: the agent-sense zone is untouched by library renames
- **WHEN** a change renames library vocabulary
- **THEN** no file under the paths above is modified

#### Scenario: component-testing createHarness gap is closed
- **WHEN** the Known gaps table in `docs/internal/spec/core-public-api.md`
  is read
- **THEN** it does not mention `component-testing` together with
  `createHarness`

### Requirement: The do-not-touch guard ignores declarations that keep their exported name
The library-vocabulary rename classifier in
`packages/core/test/unit/rig-rename-layout.test.ts` SHALL treat a removed
`export` line in a package `src/` tree or `examples/` as a rename only when
what it exported does not come back on an added line of the same diff. For a
declaration (`interface`, `type`, `class`, `function`, `const`, `let`, `var`,
`enum`, `namespace`) that is its declared name. For a re-export or
`export *` it is the whole statement, verbatim. Removed `src/` files and
`src/` file renames still count as renames, as before.

Rung (GH-19): source + spec. The spec WHEN is "a change renames library vocabulary".
The old classifier counted any removed export line, so this change (which
widens the `extends` clause of `PresignerProbe` and `PresignPendingCall`
and renames nothing) was flagged, and the zone guard then failed on the
mandated `test/docs-truth` edit.

#### Scenario: a changed declaration that keeps its exported name is not a rename
- **WHEN** the diff removes `export interface PresignerProbe extends Probe<…> {`
  and adds `export interface PresignerProbe extends ForwardableProbe<…> {`
- **THEN** the classifier reports no vocabulary rename

#### Scenario: a removed exported name is still a rename
- **WHEN** the diff removes `export function createHarness(…)` and adds
  `export function createRig(…)`, or removes an export with no matching addition
- **THEN** the classifier reports a vocabulary rename

#### Scenario: a re-export must come back verbatim
- **WHEN** `export { createHarness } from './rig';` is replaced by `export { createRig } from './rig';`
- **THEN** the classifier reports a vocabulary rename; re-adding the identical line does not

### Requirement: Do-not-touch classifier coalesces touches by path
The do-not-touch classifier SHALL collapse multiple touches that share a
path into one classification before it decides whether that path
offends. A path SHALL be classified as an **addition** when any of those
touches is an addition. A path SHALL be classified as a **non-addition**
only when every touch for that path is a non-addition.

Any-addition is what lets an append-only archive path that was added on
the branch and then edited in the worktree pass the guard. The rule is a
Boolean OR over that path's touches, not a true base-to-working-tree net
state. A path whose touches are all non-additions — a modification, or a
deletion of a path that already existed at the merge-base — SHALL still
offend. A path that carries an addition among its touches passes even
where the base-to-working-tree net is not an addition; the two cases
where that diverges are recorded under Known gaps.

This SHALL hold for the synthetic classifier the unit tests drive and
for the live merge-base check that concatenates the committed
`diff --name-status` list with the worktree `status --porcelain` list.

#### Scenario: a committed archive addition with unstaged edits is still an addition
- **WHEN** the classifier is given two touches for the same
  `docs/internal/archive/` path, one an addition and one a non-addition
- **THEN** that path does not appear in the offender list

#### Scenario: repeated non-additions of an archive path still offend
- **WHEN** the classifier is given two non-addition touches for the same
  `docs/internal/archive/` path
- **THEN** that path appears in the offender list

### Requirement: Do-not-touch parsers keep NUL-delimited paths verbatim
The `-z` parsers SHALL pass each git-provided path through unchanged,
except that they SHALL drop empty fields (the trailing NUL on git `-z`
output). They SHALL NOT trim whitespace from a path and SHALL NOT strip
a quote character from either end of a path. NUL-delimited git output
never quotes or escapes paths, so those transforms can only corrupt a
legitimate filename.

#### Scenario: a -z path with leading or trailing whitespace is kept
- **WHEN** a porcelain `-z` record or a diff `-z` record carries a path
  that begins or ends with a space
- **THEN** the parsed touch's path equals that git-provided path,
  including the space

#### Scenario: a -z path with boundary quotes is kept
- **WHEN** a porcelain `-z` record or a diff `-z` record carries a path
  that begins and ends with a `"` character
- **THEN** the parsed touch's path equals that git-provided path,
  including both quotes

## Known gaps

| Gap | Consequence |
| --- | --- |
| Published `.d.ts` JSDoc still says "the harness" in several factories; `packages/sql/src/factory.ts:38` shows `{ harness, driver }` shorthand | Editor-hover text for 2.x consumers is stale in prose. Cosmetic; no compile impact. |
| No mechanical guard against prose naming a `rig` parameter or key | The regression class that reached PR #50 review (six sites) can recur. A docs test would catch it. |
| `packages/mysql/test/integration/mysql.test.ts` is Docker-gated, and `packages/mysql/tsconfig.json` excludes `test` | Without Docker that file is neither executed nor typechecked locally. Pre-existing. |
| `rig.attach(promise)` that resolves after `rig.close()` rejects with `Harness is closed.` but does not close what it resolved to ([#35](https://github.com/hochgi/test-kit/issues/35)) | A late resource or adapter is leaked. Since GH-33 that can be an OS handle: a `serveS3` endpoint passed to a closed (or closing) rig keeps listening, and the caller never gets the handle to close it. |
| Any-addition coalescing is a Boolean OR, not a base-to-working-tree net state | A `docs/internal/archive/` path passes whenever one of its touches is an addition, so two cases slip through: a merge-base file deleted and recreated untracked (`D` plus `??`, and `??` counts as an addition), and a path added on the branch then deleted in the worktree (`A` plus ` D`). Telling "added on this branch" from "existed at the merge-base" needs a third git query. RD-24162's observed defect was a false gate failure, not either missed leak. |

# core: sinonFakeClock accepts real @sinonjs/fake-timers clocks

Applies to: docs/internal/spec/core-public-api.md (new requirements "sinonFakeClock
accepts @sinonjs/fake-timers clocks", "sinonFakeClock drives the clock it is given",
"Core type tests are compiled by npm test"; one row added to `## Known gaps`)
Also applies to: docs/internal/spec/docs-truth.md ("tech-design build section
matches the manifests")
Packet: none (no adapter or probe change)
Ticket: none. Found while reviewing https://github.com/hochgi/test-kit/pull/53
(the `@sinonjs/fake-timers` 15 dev bump, merged as `dde5466`)

**Semver.** Patch. `@hochgi/test-kit` goes `2.1.1 → 2.1.2`; no other package's
version or peer range moves. The one published type change: `SinonFakeTimers`'s
`tickAsync` is declared `Promise<unknown>` instead of `Promise<void>`. That
widens what `sinonFakeClock` accepts, so every call that compiled on 2.1.1 still
compiles, and the call the docs describe (`sinonFakeClock(FakeTimers.install())`)
starts compiling. What it can break: code that calls `tickAsync` through a
`SinonFakeTimers`-typed value and lets the result flow into a `void` or
`Promise<void>` slot. Examples: returning it from a `Promise<void>` function, a
hand-written `Clock` whose `advance` is `(d) => t.tickAsync(d.milliseconds)`,
assigning `t` to `{ tickAsync(ms: number): Promise<void> }`, or
`const v: void = await t.tickAsync(1)`. Each fails with TS2322 on 2.1.2 (phase 4
checked them with `tsc`). Patch is still the right call: on 2.1.1 no real
fake-timers clock fit the type, so such a value could only be a hand-written
stub or a cast, and the interface exists to accept real clocks. No runtime
change: `sinonFakeClock` already works against real fake-timers clocks (checked
on v11 and v15).

**Why.** Every `@sinonjs/fake-timers` clock returns `Promise<number>` from
`tickAsync`, and `Promise<number>` is not assignable to `Promise<void>`. So since
the first release, TypeScript users could not write the documented call:

```
TS2322: Type 'Clock' is not assignable to type 'SinonFakeTimers'.
  The types returned by 'tickAsync(...)' are incompatible between these types.
    Type 'Promise<number>' is not assignable to type 'Promise<void>'.
```

This fails with fake-timers 15's bundled types and with
`@types/sinonjs__fake-timers` 15.0.1 and 8.1.5. Nothing caught it: no test
imports `@sinonjs/fake-timers`, and core's `test/types/*.test-d.ts` files are
never compiled. Vitest's typecheck runs `tsc` against the package
`tsconfig.json`, which includes `src/` only, so it reports "Type Errors no
errors" whatever those files assert. A deliberately false `expectTypeOf` in
`packages/core/test/types/` passes `npm test` on `main` today.

## ADDED Requirements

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

The doc comment on `SinonFakeTimers` SHALL say that it is the structural subset
of a `@sinonjs/fake-timers` clock that `sinonFakeClock` accepts, that
`sinonFakeClock` reads `now` and calls `tickAsync` (ignoring its result), and
that `tick` is part of the type but is not called.

Rung: source (`sinonFakeClock` in `packages/core/src/clock.ts` awaits
`tickAsync` and ignores its value, and reads only `now` and `tickAsync`); the
docs (`docs/api-surface.md`, `docs/concepts.md`, `packages/mock/README.md` and
the `autoDetectClock` doc comment) promise the `install()` call.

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
`sinonFakeClock(timers)` SHALL return a `Clock` whose `now()` returns
`timers.now` at the time of each call, and whose `advance(d)` advances `timers`
by `d.milliseconds` with `tickAsync`, resolving after every timer due in that
window has run. A promise a timer callback starts SHALL get to settle before the
next due timer runs. It SHALL NOT install or uninstall `timers`.

Rung: source (`clock.ts`, unchanged by this delta); `docs/api-surface.md` (the
clock "takes ownership of advancing it but does not install or uninstall it").
These are characterisation tests: the behaviour is green on `main`; until now
nothing tested it.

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
`packages/core/test/types/**/*.ts` file with `tsc` when it runs, so that a
failing `expectTypeOf`, a type error, or an unused `@ts-expect-error` in those
files fails `npm test`. The compile SHALL use the repository's base compiler
options (`tsconfig.base.json`: `strict`, `moduleResolution: Bundler`) and SHALL
resolve `@hochgi/test-kit` to the published declarations in
`packages/core/dist`, as a consumer would. It SHALL NOT change what
`npm run typecheck` (`tsc --build`) or the package build compile.

`packages/core/test/types/rig-attach.test-d.ts` SHALL compile clean under it
(today it is never compiled).

Rung: source (`packages/core/vite.config.ts` enables `typecheck` for
`test/types/**/*.ts`, so the intent is that those files are checked; Vitest
compiles only what the configured tsconfig includes). This is test
configuration, not production code, so phase 2 lands it: without it the red
bar for the type scenarios is not real. The core half of commit `49fde39` on
the unpushed local branch `test/typecheck-test-types`
(`packages/core/test/types/tsconfig.json` plus `typecheck.tsconfig` in
`packages/core/vite.config.ts`) is the candidate.

#### Scenario: a false type assertion fails the core project
- **GIVEN** the "every fake-timers clock is accepted" type test, run against
  the 2.1.1 `SinonFakeTimers` (`tickAsync(ms: number): Promise<void>`)
- **WHEN** `npx vitest run --project core` runs (after `npm run build`)
- **THEN** it reports `TypeCheckError` test failures in that file and exits
  non-zero (Vitest counts in-test type errors as failed tests; its
  `Type Errors` summary line covers only errors outside tests, so it is not the
  evidence)
- **AND** with the fixed interface every test in that file passes and the run
  exits zero

## MODIFIED Requirements

### Requirement: tech-design build section matches the manifests
(in `docs/internal/spec/docs-truth.md`; the "tooling majors" clause and one
scenario are added. The rest of the requirement is unchanged)

`docs/internal/tech-design.md` Build & Distribution SHALL match the live
root `package.json`, per-package `package.json` files, and root
`tsconfig.json`: Vite library mode emitting `./dist/index.js` (not
`.mjs`); nested `exports` with `import`/`require` and `.d.cts`; root
`build` is `npm run build --workspaces --if-present` (no preceding
`tsc --build`); tooling majors vite 6 / vitest 5 / eslint 8, and
`@sinonjs/fake-timers` at the major the root `package.json` declares;
per-package scripts include `pretest` (except pglite-driver) rather than
`test:watch`; tsconfig references include all fourteen packages plus
`examples/grpc-client` and `examples/pg-drizzle-rls`; packages *do* declare
their own `devDependencies` for vite/vitest/eslint/typescript. It SHALL NOT
claim pglite-driver has a `test/` directory. It SHALL NOT offer `tsd` as an
installed type-testing tool (`expect-type` is what is installed). Version
examples SHALL not claim the family is at `2.0.0` while packages are at 1.x.

#### Scenario: tech-design names the fake-timers major the root manifest declares
- **GIVEN** the major `M` of `devDependencies["@sinonjs/fake-timers"]` in the
  root `package.json` (read at test time, not written into the test)
- **WHEN** the Build & Distribution `devDependencies` sketch in
  `docs/internal/tech-design.md` is read
- **THEN** it declares `"@sinonjs/fake-timers"` at `^M` (any minor and patch)

Rung: issue (optional item in the task). Reading the major from the manifest,
not writing `15` into the test, follows the requirement's own wording ("SHALL
match the live root `package.json`"): a hard-coded `^15` would keep passing
after Dependabot moves the manifest to 16.

## REMOVED Requirements

n/a.

## Repository changes with no requirement

Reviewed in phase 4; no test.

- `@types/sinonjs__fake-timers` is removed from the root and `packages/core`
  `devDependencies` and from `package-lock.json`. fake-timers 15 ships its own
  types (`types/fake-timers-src.d.ts`), so nothing resolves the DefinitelyTyped
  package any more.
- `.github/dependabot.yml`: the `fake-timers-major` group is removed. With the
  types package gone it would hold one dependency, and the file's header already
  says that a major matching no group "arrive[s] as one PR per dependency". Its
  stale comment ("The runtime and its DefinitelyTyped types move as a pair") goes
  with it.
- `docs/api-surface.md` ("Clock" sketch) declares `SinonFakeTimers` as in the
  first requirement, so the type `sinonFakeClock` takes is documented. Its
  "Behavior" bullet no longer says `sinonFakeClock` requires an *installed*
  instance: it takes a clock from `install()` or from `createClock()`, as the
  first requirement does. `docs/concepts.md` ("Built-in clock implementations")
  and `packages/mock/README.md` ("Working with fake timers") say the same; the
  mock README change ships with the next mock release, with no mock version
  bump (GH-35 precedent for a sibling README).
- `packages/core/package.json` and its `package-lock.json` workspace entry go to
  `2.1.2`.

## Flow

n/a. One synchronous wrapper; no multi-party flow.

## Decisions (rung recorded)

| Decision | Outcome | Rung |
| --- | --- | --- |
| `tickAsync`'s declared result | `Promise<unknown>`: accepts `Promise<number>` (every fake-timers clock) and `Promise<void>` (2.1.1-style stubs) | Source: `sinonFakeClock` ignores the value. `Promise<number>` would reject `async tickAsync() {}` stubs; `Promise<number \| void>` gains nothing over `unknown` |
| Keep `tick` in `SinonFakeTimers` | Kept, unchanged | Semver. `sinonFakeClock` never calls it, but removing a member from an exported interface breaks object literals annotated `SinonFakeTimers` that still set `tick` (excess-property error) and reads of `t.tick`. That is not a patch. Real clocks' `tick` already fits (`number` return to a `void` method) |
| Type-test the published `.d.ts` | Type tests import `@hochgi/test-kit`, which resolves to `dist/index.d.ts` | Precedent: `packages/core/test/types/rig-attach.test-d.ts`. The defect is in what consumers compile against |
| Make core's type tests compile | In scope; landed in phase 2 as test configuration | Task ("make sure the type test actually runs"). Without it the type scenario passes whether or not the fix is in |
| `vitest run --project core` no longer compiles `packages/core/src` | Accepted. Before, Vitest's typecheck ran `tsc` over the package tsconfig (`src/` only) and would have failed on a source type error. Now it compiles `test/types` against `dist`. `src` stays covered by `npm run typecheck` (`tsc --build`) in `npm run check` and CI | Phase 4 finding. Type-checking `src` was a side effect of the bug, not something the core project was set up to do |
| `packages/mock`'s type test | Not in this change | Same gap (its `test/types` is not compiled either), but a separate package and a separate fix. Listed under Out of scope |
| Runtime scenarios use `createClock()` except one | `createClock()` touches no globals; one scenario uses the documented `install()` with `toFake: ['setTimeout', 'Date']` and uninstalls in the test | Docs promise `install()`; limiting `toFake` keeps the install away from Vitest's own timers |
| fake-timers-major Dependabot group | Removed, not reduced to one pattern | `.github/dependabot.yml` header: an ungrouped major already lands as its own PR |
| Docs-truth guard reads the major from the manifest | Yes | The requirement's own wording (match the live `package.json`) |
| Core CHANGELOG | none created | GH-35 precedent: `packages/core` has no CHANGELOG |

Doc/code discrepancy noted: `docs/api-surface.md` names `SinonFakeTimers` as
`sinonFakeClock`'s parameter but never declares it. Fixed here (see "Repository
changes").

## Out of scope (deferred)

| Item | Consequence of deferring |
| --- | --- |
| `packages/mock/test/types/checked-methods.test-d.ts` is not compiled either (same cause; the rest of branch `test/typecheck-test-types`) | A broken `CheckedMethods` type assertion still passes `npm test` until that lands |
| A mechanical guard that each package with Vitest `typecheck` enabled actually compiles its `test/types` | If `typecheck.tsconfig` is dropped from core's `vite.config.ts`, the type tests go silent again. Recorded as a Known gap |
| `docs/internal/tech-design.md` Vitest sketch (`typecheck: { enabled, include }`, around line 1497) | It shows the setup that compiled nothing and says type regressions fail CI. Still true of mock as it stands; fix it with the mock change |
| Compiling `packages/core/test/unit` | Vitest strips types there, so `clock.test.ts` ran green against the 2.1.1 interface even though it does not compile under `tsc --strict` against 2.1.1. The type file is what proves the fix |
| Testing against `@types/sinonjs__fake-timers` 8.x or fake-timers 11 types | Checked once by hand (they also fit `Promise<unknown>`); not repeated in CI, because the repo installs one version |
| `sinonFakeClock` with fake-timers' `Date`-less clocks, `shouldAdvanceTime`, or `loopLimit` | Not this defect; the wrapper only reads `now` and calls `tickAsync` |

On fold, add to `core-public-api.md` `## Known gaps`:

| Gap | Consequence |
| --- | --- |
| Nothing checks that a package with Vitest `typecheck` enabled compiles its `test/types` (core does from 2.1.2; mock does not) | Removing core's `typecheck.tsconfig`, or mock as it stands, makes `expectTypeOf` and `@ts-expect-error` in those files pass whatever they assert. |

## Acceptance mapping

1. `packages/core/test/types/sinon-fake-clock.test-d.ts` (new): the four
   type scenarios of "sinonFakeClock accepts @sinonjs/fake-timers clocks",
   importing `@sinonjs/fake-timers` and `@hochgi/test-kit`.
2. `packages/core/test/unit/clock.test.ts` (extended with a `sinonFakeClock`
   describe): the four runtime scenarios of "sinonFakeClock drives the clock it
   is given", against the real `@sinonjs/fake-timers`.
3. "Core type tests are compiled by npm test": the red run of item 1 against the
   2.1.1 interface and the green run after the fix, both through
   `npx vitest run --project core`, recorded in phase 2 and phase 3 reports and
   in the PR. `rig-attach.test-d.ts` compiling clean is part of the green run.
4. `test/docs-truth/docs-truth.test.ts` ("tech-design root scripts match
   package.json", or a new `it` beside it): the fake-timers major scenario.
5. Dependencies, `dependabot.yml`, `docs/api-surface.md`, the doc comment and
   the version: reviewed in phase 4.

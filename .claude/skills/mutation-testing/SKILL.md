---
name: mutation-testing
description: >-
  How to run this repository's mutation testing (Stryker) and CRAP
  gates. Use in phase 4 (verify-changes) after npm run check, or when
  asking whether green means anything.
---

# Mutation testing — Stryker how-to

This repository scores coverage quality with Stryker and CRAP. Phase 4
runs the incremental scripts after `npm run check` and reports the output.
It does not hand-apply survivors and it does not decide a mutant is
equivalent. Coder and reviewer do not run these gates. On a survivor
kick-back, the test-author hand-applies before treating it as a missing test.

## Commands

```bash
npm run test:mutation -- core          # one published package directory name
npm run test:mutation:changed          # packages/*/src changed vs origin/main, else main
npm run crap                           # istanbul coverage via vitest.mutation.config.ts, then CRAP
npm run crap:changed                   # same, scoped to changed production src
```

None of these are a step of `npm run check`. `thresholds.break` is `null`;
this is not a CI merge gate.

## Why vitest.mutation.config.ts exists

`npm test` still resolves workspace packages through `dist/` (each
package `vite.config.ts`). A mutant applied to `src` is never loaded by
the default suite.

Stryker uses `vitest.mutation.config.ts`, which aliases every
`@hochgi/test-kit*` name to `packages/<dir>/src/index.ts` so mutants
in `src` are the modules under test. `vitest.related` is `false` because
tests import by package name, not by file path.

Package scope is the file `.stryker-package` (copied into the Stryker
sandbox). Do not rely on `STRYKER_PACKAGE` inside the Vite-bundled
config.

Do not set Stryker `vitest.dir`. Scope tests via include driven by
`.stryker-package`. Core include is in-process `packages/*/test` except
`packages/mysql/test` and four core layout files that fail a sandbox
dry run. When the package is `mysql`, include is
`packages/mysql/test/**/*.test.ts` and that glob is not excluded. When
`.stryker-package` is absent (CRAP), include is all package tests and
mysql tests are not excluded.

`concurrency` is `1` for `mysql` (Testcontainers). Other packages use `4`.

## Timeouts and Docker

The mutation config is one flat project, so every test in a run shares one
`testTimeout` and one `hookTimeout`. It takes the longest that a package in
scope declares in its own `packages/<dir>/vite.config.ts`: 120 s whenever mysql
is in scope, 60 s for the PGlite packages, and Vitest's 5 s / 10 s defaults for
a package that declares neither. When a package's tests time out only under
Stryker or CRAP, raise that package's own timeouts. Do not pass
`--testTimeout` by hand to get a report.

`test:mutation -- mysql` and `crap:changed` on a mysql `src` change set
`TEST_KIT_REQUIRE_DOCKER=1`. With that set, an unreachable Docker fails the
mysql integration files at import instead of skipping them. A skipped suite
would give Stryker no covering tests and CRAP no coverage, without saying so.
Start Docker before scoring mysql. `test:mutation:changed` on a mysql change
stops at mysql when Docker is unreachable, and the packages after it are not
mutated. `npm run crap` does not set the variable.

## Zero mutants is a failure

A Stryker JSON report with 0 mutants is a defect, including the case
where the mutate glob matched no files. Treat that as
[stryker-js#6183](https://github.com/stryker-mutator/stryker-js/issues/6183)
until proven otherwise: fail closed. `#6183` did not reproduce on
`@babel/generator@8.0.5` in the original spike; the wrapper still
exits non-zero.

Before blaming `#6183`, check the mutate glob. Stryker's CLI parses
`--mutate` with a comma splitter and keeps only the **last** occurrence,
so repeating the flag silently throws away every earlier glob. Pass one
`--mutate` with the globs comma-joined; negations are honoured as
elements of that list. Three `--mutate` flags left a bare `!*.d.ts`
negation and instrumented 0 mutants for every package.

## Survivors

Hand-apply survivors before treating them as missing tests.
[stryker-js#6192](https://github.com/stryker-mutator/stryker-js/issues/6192)
can report false survivors. The `duration.ts` `<` vs `<=` survivors in
the spike were genuine; still hand-check before adding tests.

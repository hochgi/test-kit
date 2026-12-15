# Every Vitest typecheck project compiles its type tests

Applies to: docs/internal/spec/ci-gate.md (new requirement after "Vitest
projects live in vitest.config.ts")
Also touches: a new test file under `test/ci-gate/`. On fold, also remove the
`docs/internal/spec/core-public-api.md` Known gaps row "Nothing checks that a
package with Vitest `typecheck` enabled compiles its `test/types`" (added by
hochgi/test-kit#61, if it has merged): this guard closes that gap.
Packet: none (follow-up from hochgi/test-kit#55 and hochgi/test-kit#56)
Ticket: none

**Semver.** None. No `packages/*/src` file changes, and `test/` is not
published.

**Why.** In Vitest 5, typecheck mode runs `tsc --noEmit`, with the project
directory as `cwd`. It adds `-p <project>/<typecheck.tsconfig>` only when
`test.typecheck.tsconfig` is set. Unset, `tsc` uses the nearest
`tsconfig.json`. In this repository that is the package build config, which
includes `src/` and excludes `test/`. `tsc` then never compiles
`test/types/*.test-d.ts`, and every `expectTypeOf` and `@ts-expect-error` in it
passes no matter what it asserts. Vitest still reports the type-test files
as passed, with `Type Errors  no errors`. That held for `packages/core` and
`packages/mock`, the only two projects with typecheck enabled, until
hochgi/test-kit#55 (core) and hochgi/test-kit#56 (mock) pointed
`typecheck.tsconfig` at a `test/types/tsconfig.json`. Nothing stops a third
package, or an edit to either config, from bringing the gap back. A
deliberately false `expectTypeOf<string>().toEqualTypeOf<number>()` in
`packages/mock/test/types/` passed `npx vitest run --project mock` before
hochgi/test-kit#56 and fails after it.

## ADDED Requirements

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

## MODIFIED Requirements

n/a

## REMOVED Requirements

n/a

## Flow

n/a

## Decisions (rung recorded)

| Decision | Outcome | Rung |
| --- | --- | --- |
| Which projects are checked | Every entry in root `vitest.config.ts` `test.projects`, which is the full set `npm test` runs. Today these are 20 directories, each with a `vite.config.ts` | Source ("Vitest projects live in vitest.config.ts") |
| Which config file is read | The one Vitest 5 picks for a directory entry: `vitest.config.*` before `vite.config.*`, extensions in Vitest's order. A library package that keeps `vite.config.ts` for its build and adds `vitest.config.ts` for tests would otherwise be read from the wrong file, and pass silently. The name and extension lists are copied, because Vitest exports them only from a hashed internal chunk | Source (Vitest 5.1.2 `CONFIG_NAMES` and `CONFIG_EXTENSIONS`, used by its directory resolution) |
| Require an explicit `typecheck.tsconfig` rather than model `tsc`'s search for the nearest `tsconfig.json` | Required. Unset, Vitest passes no `-p`, and the nearest `tsconfig.json` in every package here is the build config, which excludes `test/` | Requested (the hand-off for this guard) + source (Vitest 5.1.2 typechecker `spawn`) |
| Coverage means "a root file of the tsconfig", not "reachable from one" | Root files only. Type-test files are not imported by anything, so a type test that is only reachable is not a case that comes up. Root files are the conservative reading | Source (Vitest compiles exactly the `-p` project) |
| A typecheck include that matches no file is rejected | Rejected. A mistyped include runs no type tests, and Vitest still reports the project green, which is the same silent pass this guard exists to stop | Requested (the type tests must actually compile) |
| Static check through the TypeScript config parser and a glob, not an end-to-end canary run of `vitest --typecheck` | Static. A canary file inside a package races the parallel `npm test` run of that package. A temporary fixture outside the workspace cannot resolve `vitest` or `expect-type`. The static check needs no `tsc` run, so it is fast | Measurement (the canary proof in hochgi/test-kit#56) + mechanism |
| Fixture scenarios beside the repository scenario | Included. On a repository where every project passes, the repository scenario alone cannot show that the check rejects anything. One fixture is a whole workspace, so the walk over `test.projects` that the repository scenario relies on is itself shown to reject a project. Without it, phase 5 hand-mutations that dropped every rejection, or skipped the first entry, passed every test | Mechanism + measurement (phase 5) |
| Globbing uses Node's `fs.globSync` with a glob-pattern `exclude`, not `tinyglobby` | `tinyglobby` (Vitest's own globber) is only hoisted through `vitest`, not a declared root devDependency. A glob-pattern `exclude` needs Node 22.14+. Vitest 5's own `engines` is `^22.12.0 \|\| ^24.0.0 \|\| >=26.0.0`, so the only Node where `npm test` runs but this check cannot is 22.12 to 22.13. There the check throws a `TypeError`, so it cannot pass silently. CI's `node-version: 22` resolves to the latest 22.x | Source (root `package.json`, `.github/workflows/ci.yml`) + Node changelog |
| Vitest's defaults come from `vitest/config` `configDefaults` | Read, not copied. A Vitest upgrade that changes the default typecheck include moves the check with it | Source (`configDefaults.typecheck`) |

## Out of scope (deferred)

| Item | Consequence of deferring |
| --- | --- |
| Checking that `test.include` and `typecheck.include` do not overlap | A `*.test.ts` file matched by both would also be type-checked. Neither core nor mock overlaps today |
| Checking `typecheck.checker`, `typecheck.build` or `typecheck.allowJs` | No project sets them. A project that sets `typecheck.build` passes `--build` without `-p`, and this check would not model it |
| `test.projects` entries that are not a directory: inline config objects, globs such as `packages/*`, or paths to a config file | Every entry today is a directory. An inline object fails the repository scenario as a non-string entry. A glob or a file path fails it because it does not name an existing directory. Either way it fails loudly rather than being skipped |
| Type tests under a dot-directory (for example `test/.cache/x.test-d.ts`) | Vitest globs with `dot: true`, but Node's glob has no `dot` option and skips dot-directories. The check would not count such a file, so one left out of the tsconfig would pass. No type test lives under a dot-directory today |
| Type tests reached through a symlinked directory (for example `test/types/linked -> ../../shared-types`) | Vitest's globber follows symlinked directories under `**`; Node's glob does not. The check would not count such a file, so one left out of the tsconfig would pass, and a project whose only type tests sit there would be rejected as "no file matched". No type test sits behind a symlink today |
| Projects that set `test.dir` or `root` | Vitest 5 matches the typecheck include against `test.dir` (else `root`), and resolves `typecheck.tsconfig` against `root`. The check uses the project directory for both. No typecheck project sets either today. One that did would most likely be rejected (no file matched, or extra files named), rather than pass silently |

## Acceptance mapping

1. Loading every `test.projects` entry and running the check rejects none, and at least one project enables typecheck.
2. A fixture workspace listing `a`, `b`, `c` reports entries `[a, b, c]`, typecheck entries exactly `[a, b]`, and the single rejection `a` with the reason "`typecheck.tsconfig` unset". `c` has no config file.
3. A fixture whose `vitest.config.ts` enables typecheck without `typecheck.tsconfig`, beside a `vite.config.ts` without typecheck, is rejected with the reason "`typecheck.tsconfig` unset".
4. A fixture that enables typecheck without `typecheck.tsconfig` is rejected with the reason "`typecheck.tsconfig` unset".
5. A fixture whose tsconfig includes `src/**/*.ts` only is rejected, naming `test/types/a.test-d.ts`.
6. A fixture with no `typecheck.include` is rejected, naming `test/b.test-d.ts` (Vitest's default include matched it).
7. A fixture whose `typecheck.tsconfig` names no file is rejected, naming `./test/types/tsconfig.json`.
8. A fixture whose typecheck exclude matches the one type test its tsconfig leaves out is not rejected.
9. A fixture whose typecheck include matches no file is rejected with the reason "no file matched".
10. A fixture that does not enable typecheck is not rejected.
11. A fixture whose `test/types/tsconfig.json` includes `./**/*.ts` is not rejected.

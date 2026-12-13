# GH-35 core: close a resource that rig.attach refuses after rig.close()

Applies to: docs/internal/spec/core-public-api.md ("Rig lifecycle behaviour")
Also touches on fold: the `#35` row of `## Known gaps` in
`docs/internal/spec/core-public-api.md`, and the matching `#35` row of
`## Out of scope (deferred)` in `docs/internal/spec/s3-serve.md` (both removed)
Packet: none (run started from the issue; no adapter or probe changes)
Ticket: https://github.com/hochgi/test-kit/issues/35

**Semver.** Patch. `@hochgi/test-kit` goes `2.1.0 → 2.1.1`. No type changes,
no new export. The only observable change: an object that `attach` refuses
because the rig is closed now has its `close()` called, and a refused
promise's rejection is reported instead of left unhandled. The refusal itself
is unchanged — same `Error`, same message `Harness is closed.`, same
synchronous throw on the synchronous path. No other package's version moves.
`packages/s3/README.md` changes (one out-of-scope bullet), with no s3 release:
it ships with the next s3 version.

**Why.** Since `serveS3` (GH-33) the refused object can be a listening TCP
server. `rig.attach(serveS3(...))` on a closed or closing rig leaves it
listening, and the caller never gets the handle to close it.

## ADDED Requirements

### Requirement: Rig docs describe closing a refused object
`docs/concepts.md` ("Rig Pattern") and `docs/api-surface.md` (Rig: the
`attach` doc comment's implementation sketch, and the "Behavior" bullet on
`attach` after `close()`) SHALL state that an object `attach` refuses because
the rig is closed is closed first (best-effort, errors to `console.error`),
that the refusal error is unchanged, and that on the promise path the
rejection comes after that `close()` settles. `packages/core/README.md`'s
rig bullet list SHALL say the same in one bullet.

`packages/s3/README.md` ("Out of scope") SHALL NOT say that an endpoint passed
to a closed or closing rig keeps listening on `@hochgi/test-kit` 2.1.1 and
later. It SHALL say that from core 2.1.1 `rig.attach` closes an endpoint it
refuses, and that on core 2.1.0 the endpoint keeps listening, so start
endpoints while the rig is open.

`packages/core/package.json` SHALL be on 2.x at or above `2.1.1`.

#### Scenario: docs no longer describe the leak as current
- **WHEN** `docs/concepts.md`, `docs/api-surface.md`, `packages/core/README.md`
  and `packages/s3/README.md` are read
- **THEN** each describes the refused object being closed, and none says a
  refused object is left open on core 2.1.1 or later

## MODIFIED Requirements

### Requirement: Rig lifecycle behaviour
(in `docs/internal/spec/core-public-api.md`; the after-close bullet is
replaced by the first bullet below, the "Refused objects are closed" bullet
is added after it, and the scenarios below are added. The other bullets of
the requirement are unchanged)

- After close, `attach` SHALL **throw synchronously** with
  `Harness is closed.` — including when a promise is passed after close — and
  `reset()` SHALL reject with the same message. A promise attached *before*
  close rejects asynchronously with the same message when it resolves after
  close. `close()` itself SHALL be **idempotent** — calling it again returns
  without error.
- **Refused objects are closed.** When `attach` refuses an object because the
  rig is closed (or closing: `rig.close()` has been called and not yet
  resolved), it SHALL first call that object's `close()`, best-effort, at
  most once per rig, unless the object has no `close` function, is already
  attached to this rig (`rig.close()` closes attached objects), or was
  already refused by this rig. A `close()` that throws, or returns a promise
  that rejects, and a `close` property whose getter throws, SHALL be
  reported with `console.error` (the thrown or rejected value among its
  arguments) and SHALL NOT change the refusal. A `null` or `undefined` value
  (outside the declared types) SHALL be refused with nothing closed and
  nothing reported. A value whose `then` throws when read or called SHALL be
  refused with `Harness is closed.` all the same, with that error reported
  through `console.error` and nothing closed. Closing a refused object SHALL
  NOT produce an unhandled rejection. The three paths:
  - `attach(object)` after close: calls `close()` without waiting for it,
    then throws `Harness is closed.` synchronously.
  - `attach(promise)` after close: throws `Harness is closed.`
    synchronously, as today. When the promise resolves, the value is closed
    as above. When it rejects there is nothing to close: the rejection SHALL
    be reported with `console.error` and SHALL NOT become an unhandled
    rejection (today it does).
  - `attach(promise)` before close, resolving after close: the returned
    promise SHALL reject with `Harness is closed.` only after the value's
    `close()` has settled (resolved, rejected or thrown). A promise that
    rejects keeps rejecting with its own error, with nothing closed and
    nothing reported, as today.

Rung (GH-35): issue (close first, best-effort, `console.error`; refusal
unchanged); `console.error` follows `rig.close()` in
`packages/core/src/rig.ts`.

#### Scenario: an object attached after close is closed, and attach still throws
- **GIVEN** a rig on which `await rig.close()` has run
- **WHEN** `rig.attach({ reset, close: spyC })` is called
- **THEN** it throws synchronously an `Error` whose message is exactly
  `Harness is closed.`
- **AND** `spyC` was called once by the time the throw is caught, with `this` bound to the refused
  object (as `rig.close()` calls `adapter.close()`)

#### Scenario: a promise passed after close is closed when it resolves
- **GIVEN** a closed rig and a deferred promise of `{ reset, close: spyC }`
- **WHEN** `rig.attach(promise)` is called
- **THEN** it throws `Harness is closed.` synchronously and `spyC` has not been called
- **AND** after the promise resolves (and a microtask turn), `spyC` was called once

#### Scenario: a promise passed after close that rejects is reported, not unhandled
- **GIVEN** a closed rig and a `console.error` spy
- **WHEN** `rig.attach(promise)` throws `Harness is closed.` and the promise then rejects with `err`
- **THEN** `console.error` was called once with `err` among its arguments
- **AND** no unhandled rejection is reported for the test

#### Scenario: a promise attached before close is closed before the rejection
- **GIVEN** an open rig, a deferred promise of `{ reset, close }` whose `close`
  returns a deferred promise, and `const p = rig.attach(promise)`
- **WHEN** `await rig.close()` runs, then the promise resolves
- **THEN** `close` was called once and `p` has not settled while `close`'s promise is pending
- **AND** after `close`'s promise resolves, `p` rejects with an `Error` whose
  message is exactly `Harness is closed.`

#### Scenario: a close error is reported and does not change the refusal
- **GIVEN** a closed rig and a `console.error` spy
- **WHEN** `rig.attach` is given an object whose `close` throws `e1`
- **THEN** it throws `Harness is closed.` synchronously and `console.error` was called with `e1` among its arguments
- **AND** **WHEN** an object whose `close` returns a promise rejecting with `e2`
  is refused the same way, `console.error` is called with `e2` among its
  arguments after that promise rejects
- **AND** **WHEN** a promise attached before close resolves after close to an
  object whose `close` rejects with `e3`, the attach promise rejects with
  `Harness is closed.` and `console.error` was called with `e3` among its arguments

#### Scenario: an object without close is refused as before
- **GIVEN** a closed rig and a `console.error` spy
- **WHEN** `rig.attach({ adapter: {}, probe: {} })` is called
- **THEN** it throws `Harness is closed.` synchronously, and `console.error` was not called

#### Scenario: an object already attached is not closed again
- **GIVEN** `rig.attach(r)` where `r` has a `close` spy, then `await rig.close()`
- **WHEN** `rig.attach(r)` is called again
- **THEN** it throws `Harness is closed.` synchronously and `r.close` was called once in total

#### Scenario: attach while rig.close() is still running
- **GIVEN** an attached resource whose `close` returns a pending deferred promise, and `rig.close()` called and not awaited
- **WHEN** `rig.attach({ reset, close: spyC })` is called before that deferred resolves
- **THEN** it throws `Harness is closed.` synchronously and `spyC` was called once
- **AND** after the deferred resolves, `rig.close()` resolves

#### Scenario: an object is closed at most once per rig, even from its own close
- **GIVEN** a closed rig and `r` whose `close` spy calls `rig.attach(r)` (and lets its throw escape)
- **WHEN** `rig.attach(r)` is called, then called again
- **THEN** each call throws `Harness is closed.` synchronously, `r.close` was called once in total,
  and `console.error` was called with the inner `Harness is closed.` error among its arguments

#### Scenario: an unreadable close or a nullish value does not leak a rejection
- **GIVEN** a closed rig and a `console.error` spy
- **WHEN** `rig.attach` is given an object whose `close` getter throws `e4`
- **THEN** it throws `Harness is closed.` synchronously and `console.error` was called with `e4` among its arguments
- **AND** **WHEN** `rig.attach(undefined)` and `rig.attach(null)` are called (cast past the types), each throws
  `Harness is closed.` synchronously and `console.error` is not called
- **AND** **WHEN** a promise attached before close resolves to `undefined` after close, the attach promise
  rejects with `Harness is closed.`
- **AND** no unhandled rejection is reported for the test

#### Scenario: a then that throws does not replace the refusal
- **GIVEN** a closed rig and a `console.error` spy
- **WHEN** `rig.attach` is given a resource (`reset` + `close` spies) whose `then` getter throws `e5`, and
  separately one whose `then` is a function that throws `e6` when called
- **THEN** each call throws `Harness is closed.` synchronously, and `console.error` was called with
  `e5` and with `e6` among its arguments, and neither `close` spy was called
- **AND** no unhandled rejection is reported for the test

#### Scenario: a promise attached before close that rejects is unchanged
- **GIVEN** an open rig, a `console.error` spy, and `const p = rig.attach(promise)`
- **WHEN** `await rig.close()` runs, then the promise rejects with `err`
- **THEN** `p` rejects with `err`, and `console.error` was not called

#### Scenario: a serveS3 endpoint passed to a closed rig stops listening
- **GIVEN** a closed rig and the `TCPServerWrap` count of `process.getActiveResourcesInfo()` before `serveS3`
- **WHEN** `const p = serveS3({ ... })` is passed to `rig.attach(p)` (which throws `Harness is closed.`), and `p` resolves to `endpoint`
- **THEN** a `fetch` to `endpoint.url` eventually rejects and the count returns to its earlier value
  (polled, not after a fixed delay)

#### Scenario: a serveS3 endpoint that resolves after rig.close is closed before the rejection
- **GIVEN** an open rig and the `TCPServerWrap` count before `serveS3`
- **WHEN** `const p = rig.attach(serveS3({ ... }))` is followed at once by `await rig.close()`
- **THEN** `p` rejects with `Harness is closed.`
- **AND** immediately after that rejection the count is back to its earlier value

This scenario proves the endpoint is closed by the time `p` rejects. It
cannot prove that the rejection waited for `close()` to settle, because
`serveS3`'s `close()` stops listening synchronously. The core scenario "a
promise attached before close is closed before the rejection" proves the
ordering.

## REMOVED Requirements

n/a. On fold, remove the `#35` Known gaps row from `core-public-api.md` and
the `#35` out-of-scope row from `s3-serve.md`: the gap is closed.

## Flow

```mermaid
sequenceDiagram
    participant T as Test
    participant R as rig.attach
    participant X as Refused object
    participant L as console.error
    alt object, rig closed
        T->>R: attach(object)
        R->>X: close() (not awaited)
        R-->>T: throw Harness is closed.
        opt close throws or rejects
            X-->>L: error
        end
    else promise, rig closed
        T->>R: attach(promise)
        R-->>T: throw Harness is closed.
        alt promise resolves
            R->>X: close() on the value
        else promise rejects
            R->>L: rejection
        end
    else promise before close, resolves after close
        T->>R: attach(promise) returns p
        T->>R: rig.close()
        R->>X: close() on the value, awaited
        opt close throws or rejects
            X-->>L: error
        end
        R-->>T: p rejects Harness is closed.
    end
```

## Decisions (rung recorded)

| Decision | Outcome | Rung |
| --- | --- | --- |
| Close a refused object | Call its `close()` once, best-effort, before refusing | Issue |
| Close errors | `console.error`, refusal unchanged | Issue; precedent `rig.close()` in `core/src/rig.ts` |
| Synchronous path | `close()` called, not awaited, then the synchronous throw | Issue ("the synchronous throw stays synchronous") |
| Promise attached before close, resolving after | Await the value's `close()` before rejecting, so a caller that awaits the rejection sees the resource closed | Issue ("first calls close()"); awaiting matches `rig.close()`, which awaits each adapter's `close()`. A `close()` that never settles holds that rejection, as it holds `rig.close()` |
| Promise passed after close | Still a synchronous throw; its value is closed on resolve | Issue (its motivating example is `rig.attach(serveS3(...))` on a closed rig, which is this path) |
| A promise passed after close that rejects | Reported with `console.error` instead of left as an unhandled rejection | Issue (report errors with `console.error`); the caller already got the synchronous throw and holds no handle to the promise. Changes today's unhandled rejection; no other observable change |
| A promise attached before close that rejects | Unchanged: `p` rejects with the promise's error, nothing reported | Source (today's behaviour); the caller holds `p` and sees the error |
| Object already attached | Not closed again by `attach` | Issue acceptance ("`close()` is called once"); `rig.close()` already closed it |
| "Already attached" means to this rig | An object attached to an open rig A and passed to a closed rig B is closed by B | Phase 4 design question. B refuses it and cannot tell that A still owns it; passing an object to a stale rig is itself a test bug, and closing it is the safe side |
| At most once per rig | Each rig remembers what it has refused; a second refusal of the same object (including one from inside that object's own `close()`) does not close it again | Phase 4 finding: a `close()` that re-attached itself recursed until the stack overflowed, and a twice-refused object was closed twice. Issue acceptance ("`close()` is called once") |
| Unreadable `then` | A `then` that throws when read or called is reported, and the refusal is still `Harness is closed.` | Phase 5 finding (N1): reading `then` before refusing let its error replace the refusal, which on main was always `Harness is closed.` |
| Unreadable `close`, nullish value | A throwing `close` getter is reported like a throwing `close()`; `null` / `undefined` are refused with nothing closed | Phase 4 finding: both produced an unhandled `TypeError` (or replaced the refusal on the promise path). Only the getter is allowed by the types; nullish values keep main's clean refusal |
| Object without `close` | Refused as before, nothing reported | Source: `ProbedAdapter` has no `close`; `rig.close()` skips adapters without one |
| Closing vs closed | Same: `closed` is set when `rig.close()` starts | Source (`rig.ts` sets the flag before awaiting adapters) |
| s3 README | Out-of-scope bullet rewritten; no s3 version bump | README-only change; ships with the next s3 release. s3's peer floor stays `^2.1.0`, so the bullet names both core versions |
| Core CHANGELOG | none created | GH-33 precedent: `packages/core` has no CHANGELOG |

## Out of scope (deferred)

| Item | Consequence of deferring |
| --- | --- |
| A timeout on a refused object's `close()` | A `close()` that never settles holds the promise-path rejection, as it holds `rig.close()` |
| Making `rig.close()` wait for refused objects' `close()` | On the synchronous paths nothing awaits the refused `close()`; the caller already got the throw |
| Core CHANGELOG | Core 2.1.1 is described in the PR only |
| A `console.error` that throws (a fail-on-console setup) | A refused `close()` that throws then leaves an unhandled rejection, and a refused value whose `then` throws makes `attach` throw the console error instead of `Harness is closed.`. `rig.close()` has the same exposure today |
| `docs/internal/tech-design.md` "Rig Implementation" | Its `attach` sketch was out of date before this change and still is |
| Stryker skips any function inside an `as` expression | Repo-wide: the `recordCall` closures in bull, kafka and redis are not mutated. `attach` itself is now a named function, so it is |

## Acceptance mapping

1. `packages/core/test/unit/rig-attach-refused.test.ts` (new): the twelve core
   scenarios, with `vi.fn()` close spies, deferred promises, and a
   `console.error` spy.
2. `packages/s3/test/integration/serve-s3-lifecycle.test.ts`: the two serveS3
   scenarios, with `TCPServerWrap` counts (polled with `vi.waitFor` on the
   synchronous path).
3. Docs and `packages/core/package.json` version (reviewed in phase 4; no test).

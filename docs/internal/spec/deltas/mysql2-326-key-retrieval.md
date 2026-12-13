# test-kit-mysql: authenticate on mysql2 3.26+ (`allowPublicKeyRetrieval` off by default)

Applies to: docs/internal/spec/mysql.md (new capability file, created on fold
from the requirements below)
Also touches: `packages/mysql/README.md`, `docs/api-surface.md` ("MySQL
Adapter API"), root `package.json`, `packages/mysql/package.json`,
`package-lock.json`
Packet: none (run started from a maintainer brief; no adapter or probe shape
changes)
Ticket: none. Found while reviewing hochgi/test-kit#45, which held the dev
`mysql2` at 3.23.1 to keep CI green.

**Semver.** Patch. `@hochgi/test-kit-mysql` goes `2.0.2 → 2.0.3`. No type
changes, no new export, no new option. The peer range stays
`mysql2 >=3.0.0`. No other package's version moves.

**Why.** mysql2 3.26.0 turned `allowPublicKeyRetrieval` off by default. The
factory connects to the Testcontainers `mysql:8.0` image without TLS, with
only `{ uri, multipleStatements }`. MySQL 8's default
`caching_sha2_password` needs the server's RSA public key for a full
authentication over a non-TLS connection, so on mysql2 3.26.0 and later the
very first connection fails with code `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`
("Server requested authentication using caching_sha2_password, which needs
the server's RSA public key … set `allowPublicKeyRetrieval` to `true`"), and
`createProbedMysqlAdapter` rejects from `bootstrap`. The published 2.0.2
admits any mysql2 `>=3.0.0`, so a consumer who installs mysql2 today cannot
construct the adapter.

Facts this delta rests on, checked against the mysql2 tarballs and a real
`mysql:8.0` container (Testcontainers 12.2.2):

1. mysql2 3.0.0–3.25.x retrieve the key unconditionally. They do not know
   the `allowPublicKeyRetrieval` option, and print
   `Ignoring invalid configuration option passed to Connection: allowPublicKeyRetrieval. This is currently a warning, but in future versions of MySQL2, an error will be thrown …`
   to `console.error` once per pool when it is passed.
2. mysql2 3.26.0+ accept it (boolean, or the string `'true'`); with it
   `true` the handshake is the one 3.0–3.25 performed.
3. The server caches a user's hash after one successful full
   authentication. Later connections of that user take the fast path and
   never need the key, until the cache is emptied (`FLUSH PRIVILEGES`,
   `ALTER USER`, a restart). The maintenance pool always authenticates
   first (bootstrap), so the application pool's first connection succeeds
   even without the option — unless the cache was emptied in between.
4. `ssl: { rejectUnauthorized: false }` also works on `mysql:8.0`, on every
   mysql2 3.x, but fails with any image whose server has TLS off.

## ADDED Requirements

### Requirement: Both pools authenticate on every mysql2 the peer range admits
`createProbedMysqlAdapter` SHALL create its application pool and its
maintenance pool so that each one completes a full `caching_sha2_password`
authentication over the container's non-TLS connection on every mysql2
version the peer range `>=3.0.0` admits, including 3.26.0 and later.

- When the installed mysql2 recognises the `allowPublicKeyRetrieval`
  connection option, the factory SHALL set it to `true` on **both** pools.
- When the installed mysql2 does not recognise it (3.0.0–3.25.x, which
  retrieve the key anyway), the factory SHALL NOT pass it, so constructing
  the adapter writes no `Ignoring invalid configuration option` line.
- When the factory cannot tell whether the option is recognised, it SHALL
  pass it: an extra warning line is recoverable, a refused handshake is not.
- The connection SHALL stay non-TLS and SHALL carry no other new option, so
  every `image` that constructed an adapter before this change still does.
- `container.connectionUri` SHALL be unchanged: the value
  `StartedMySqlContainer.getConnectionUri()` returns, with no query string
  added.

#### Scenario: construction succeeds against a cold authentication cache
- **WHEN** `createProbedMysqlAdapter` is awaited against a freshly started `mysql:8.0` container, with the workspace's dev mysql2 (3.26.x) installed, so the maintenance pool's first connection needs a full authentication
- **THEN** construction resolves, the table the bootstrap created exists, and `SELECT CURRENT_USER() AS u` through the probed `adapter` resolves to one row whose `u` is `testuser@%`

#### Scenario: the application pool authenticates after the cache is emptied
- **WHEN** an adapter has been constructed and the SUT has not yet sent any statement through the probed `adapter`, a separate root connection runs `FLUSH PRIVILEGES`, and the SUT then sends `SELECT CURRENT_USER() AS u` through the probed `adapter`
- **THEN** the statement resolves to one row whose `u` is `testuser@%`, and `probe.calls` holds exactly that one call

#### Scenario: constructing the adapter writes no unknown-option warning
- **WHEN** `createProbedMysqlAdapter` is awaited while every `console.error` call is recorded
- **THEN** no recorded message contains `Ignoring invalid configuration option`

#### Scenario: connectionUri carries no added options
- **WHEN** an adapter has been constructed
- **THEN** `container.connectionUri` parses as a `mysql:` URL whose `search` is empty, whose username is `container.username` and whose port is `container.port`

#### Scenario: the option reaches both pools when mysql2 recognises it
- **WHEN** the adapter is constructed with a mysql2 whose root `ConnectionConfig`, constructed with `{}`, has an `allowPublicKeyRetrieval` property, own or inherited (3.26.0+ assign it on every instance), and `createPool` options are recorded
- **THEN** both recorded `createPool` calls carry `allowPublicKeyRetrieval: true`, one with `multipleStatements: false` and one with `multipleStatements: true`, each with `uri` equal to `container.connectionUri` and no key other than `uri`, `multipleStatements` and `allowPublicKeyRetrieval`

#### Scenario: the option is withheld when mysql2 does not recognise it
- **WHEN** the adapter is constructed with a mysql2 whose `ConnectionConfig`, constructed with `{}`, has no `allowPublicKeyRetrieval` property (3.0.0–3.25.x)
- **THEN** neither recorded `createPool` call has an `allowPublicKeyRetrieval` key

#### Scenario: the option is passed when mysql2 exports no ConnectionConfig
- **WHEN** the adapter is constructed with a mysql2 whose root export has no `ConnectionConfig` function
- **THEN** both recorded `createPool` calls carry `allowPublicKeyRetrieval: true`

#### Scenario: the option is passed when ConnectionConfig throws
- **WHEN** the adapter is constructed with a mysql2 whose `ConnectionConfig` constructor throws
- **THEN** both recorded `createPool` calls carry `allowPublicKeyRetrieval: true`

#### Scenario: the option is passed when reading ConnectionConfig throws
- **WHEN** the adapter is constructed with a mysql2 whose `ConnectionConfig` export is a getter that throws
- **THEN** construction resolves and both recorded `createPool` calls carry `allowPublicKeyRetrieval: true`

### Requirement: A failed bootstrap releases everything construction acquired
This requirement restates existing behaviour; the refactor in this change
moved the code that implements it. When `bootstrap` rejects during
construction, `createProbedMysqlAdapter` SHALL end both pools, dispose the
probe root, stop the container, and then reject with the bootstrap's own
error, unchanged.

#### Scenario: construction rejects with the bootstrap's error and cleans up
- **WHEN** the adapter is constructed with a `bootstrap` that rejects with a given `Error`
- **THEN** construction rejects with that same `Error` object, `end()` has been called on both pools, the probe root has been disposed, the container's `stop()` has been called, and a later `rig.close()` resolves without trying to close the adapter

#### Scenario: both pools connect without TLS
- **WHEN** an adapter has been constructed, the bootstrap reads `SHOW SESSION STATUS LIKE 'Ssl_cipher'` through `maintenance`, and the SUT sends the same statement through the probed `adapter`
- **THEN** both return one row `{ Variable_name: 'Ssl_cipher', Value: '' }` (no TLS negotiated)

### Requirement: Docs state the mysql2 range and how to connect alongside
`packages/mysql/README.md` SHALL state, in its install section, that the
peer `mysql2` may be any 3.x from 3.0.0, including 3.26.0 and later. In the
`container` bullet of "What the adapter returns" it SHALL state that a
consumer building its own mysql2 ≥ 3.26 connection from
`container.connectionUri` must pass `allowPublicKeyRetrieval: true` (the URI
carries no options), as the adapter's own pools do.

`docs/api-surface.md` ("MySQL Adapter API", the first "Behavior" bullet)
SHALL state that both pools connect without TLS and set
`allowPublicKeyRetrieval: true` when the installed mysql2 recognises the
option (3.26.0+).

#### Scenario: README names the range and the own-connection option
- **WHEN** `packages/mysql/README.md` is read
- **THEN** it mentions `allowPublicKeyRetrieval: true` next to `connectionUri`, and states that mysql2 3.26 and later are supported

#### Scenario: api-surface states the pool options
- **WHEN** the "MySQL Adapter API" section of `docs/api-surface.md` is read
- **THEN** its first "Behavior" bullet names `allowPublicKeyRetrieval: true` and 3.26, and says the pools connect without TLS

## MODIFIED Requirements

n/a — `docs/internal/spec/mysql.md` does not exist yet. The fold creates it
from the ADDED requirements above.

## REMOVED Requirements

n/a

## Flow

```mermaid
sequenceDiagram
    participant T as Test
    participant F as createProbedMysqlAdapter
    participant M as mysql2
    participant C as MySQL 8 container
    T->>F: createProbedMysqlAdapter({ harness, bootstrap })
    F->>C: start (Testcontainers)
    F->>M: does this mysql2 recognise allowPublicKeyRetrieval?
    alt 3.26.0 and later
        F->>M: createPool({ uri, multipleStatements, allowPublicKeyRetrieval: true }) x2
    else 3.0.0 to 3.25.x
        F->>M: createPool({ uri, multipleStatements }) x2
    end
    F->>M: bootstrap(maintenance)
    M->>C: handshake (caching_sha2_password, no TLS)
    C-->>M: perform full authentication
    M->>C: request the RSA public key
    C-->>M: public key
    M->>C: password encrypted with the key
    C-->>M: OK (hash now cached)
    F-->>T: ProbedMysqlAdapter
```

## Decisions (rung recorded)

| Decision | Outcome | Rung |
| --- | --- | --- |
| How to authenticate on mysql2 3.26+ | Set `allowPublicKeyRetrieval: true` on both pools. Rejected: TLS (`ssl: { rejectUnauthorized: false }`) — fails on any `image` whose server has TLS off (a MariaDB image, a server started with TLS disabled), and is no more verified than key retrieval; a pinned `serverPublicKey` — needs reading `public_key.pem` out of the container, which depends on each image's datadir layout and adds a `docker exec` per construction; `--default-authentication-plugin=mysql_native_password` — the plugin is off by default in MySQL 8.4 and removed in 9.x, so `image: 'mysql:8.4'` or `mysql:9` would break | Source: the factory connects without TLS and `image` accepts any MySQL image. The option reproduces exactly the handshake 3.0–3.25 perform, so no image that works today stops working |
| Risk of key retrieval without TLS | Accepted | Source: the container is local, throwaway, with test credentials (`testpass`); a key substitution needs an attacker on the path to a test container |
| Pass the option only when mysql2 recognises it | Yes | Sibling precedent: no package writes to the console on the happy path (core's rig writes `console.error` only for close errors). On 3.0–3.25 the ungated option prints, per pool, a line saying it will become an error in a future version |
| When recognition cannot be determined | Pass the option | Source: the failure being fixed is a refused handshake; a warning line is the lesser outcome |
| Peer range | Stays `mysql2 >=3.0.0` | Source (`packages/mysql/package.json` is the published contract) + brief: raising the floor is semver-major |
| `container.connectionUri` | Unchanged; README tells consumers which option their own pool needs | Source: published value, taken verbatim from Testcontainers; consumers may hand it to clients other than mysql2 |
| Dev `mysql2` | `^3.26.6` in the root `package.json` and `packages/mysql` `devDependencies`, lockfile at 3.26.6 | Brief: the suite must certify the current line |
| Release | `@hochgi/test-kit-mysql` `2.0.2 → 2.0.3` | `RELEASING.md` step 1; no surface change, so patch |
| Root password in the cache-flush test | Testcontainers' default (`test`); the adapter never sets one | Test-only; mechanism |

## Out of scope (deferred)

| Item | Consequence of deferring |
| --- | --- |
| A CI job that runs the mysql suite against the lowest peer (`mysql2@3.0.0`, e.g. through an npm-alias dev dependency and a second vitest project) | The low end is certified by a manual run recorded in the PR. CI runs only 3.26.x, where the "not recognised" path never executes, so a regression there (or a mutant that always passes the option) is invisible to CI |
| Hardening the detection against a future mysql2 that keeps `allowPublicKeyRetrieval` but stops assigning it on every `ConnectionConfig` (e.g. also count it as recognised when a readable `mysql2/package.json` says ≥ 3.26) | Every mysql2 published today (3.0.0–3.26.6) is classified correctly. If a later release changes how the field is assigned, the option is withheld and construction rejects with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED` — the dev-dependency bump in this repo would show it in CI, but a consumer could hit it first |
| `markdownSection` fence handling for `~~~` and longer backtick fences (docs-truth helper) | Library docs use only three-backtick fences today; an unbalanced fence of another kind would let a section run past its next heading |
| An adapter option for TLS, a pinned `serverPublicKey`, or pass-through pool options | Consumers cannot harden or tune the adapter's own pools. Nobody has asked |
| The M4 test ("adapter.query() uses the text protocol", `mysql.test.ts`) rests on a false premise: `pool.execute("SHOW TABLES LIKE 'users'")` succeeds on `mysql:8.0`. Pre-existing | `execute`/`query` protocol routing in the driver is untested; mutants there survive. A counter such as `Com_stmt_prepare` would tell the protocols apart |
| `vitest.mutation.config.ts` sets no `testTimeout`/`hookTimeout`. Pre-existing | `crap:changed` and the mysql Stryker dry run hit the 5 s / 10 s defaults on PGlite boots and container starts under load |
| Folding this delta into `docs/internal/spec/mysql.md` | Done by the orchestrator after merge |

## Acceptance mapping

1. **Red on 3.26 without the fix.** With the dev mysql2 at 3.26.x and the
   factory unchanged, the existing suite in
   `packages/mysql/test/integration/mysql.test.ts` fails at `beforeAll`
   with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`, and so does every new scenario
   below. With the fix, all pass.
2. **Cold cache** (scenario 1): an `it` on the suite's shared adapter:
   `mysql.adapter.query('SELECT CURRENT_USER() AS u')` → `[{ u: 'testuser@%' }]`;
   the bootstrap's `users` table is visible (`SHOW TABLES LIKE 'users'`, or
   an insert/select).
3. **Emptied cache** (scenario 2): an adapter of its own (own rig, own
   container), not shared with any test that has already sent a statement
   through its `adapter`. The test opens its own mysql2 connection as root
   (`container.host` / `container.port`, user `root`, password `test`,
   `allowPublicKeyRetrieval: true`), runs `FLUSH PRIVILEGES`, closes it, then
   sends the first statement through `adapter`. Assert the row and
   `probe.calls.length === 1`. This is the only scenario that proves the
   application pool has the option: with a warm cache, scenario 1 passes
   even when only the maintenance pool has it.
4. **No unknown-option warning** (scenario 3): record `console.error` (a
   `vi.spyOn`, restored afterwards) around `createProbedMysqlAdapter`;
   assert no message contains `Ignoring invalid configuration option`.
   Before the fix it is red at `beforeAll` like item 1 (construction
   rejects). After it, on mysql2 3.26.x, every fix (gated or not) passes it;
   it discriminates only on mysql2 < 3.26 with an ungated option, so it is a
   regression guard that item 7 exercises. It may share the adapter of item
   3 if the spy wraps that construction.
4a. **Detection outcomes** (scenarios 5–8): a Docker-free test (e.g.
   `packages/mysql/test/unit/`) that mocks `mysql2` (the root export's
   `ConnectionConfig`: assigning the field / not assigning it / absent /
   throwing), `mysql2/promise` (`createPool` records its options and
   returns a pool stub whose `execute` / `query` / `end` resolve), and
   `@testcontainers/mysql` (a `MySqlContainer` whose `start()` resolves to
   a started-container stub with the getters `describeContainer` reads and
   a resolving `stop()`). These are the only scenarios that exercise the
   "not recognised" and "cannot tell" paths in CI, where mysql2 is 3.26.x.
   The adapter is imported by package name like every other test; the
   workspace-linked `dist/` resolves outside `node_modules`, so vitest
   transforms it and `vi.mock` applies to its imports — confirm this rather
   than assume it.
5a. **Non-TLS** (scenario 9): on the suite's shared adapter, the bootstrap
   records the maintenance session's `Ssl_cipher`; an `it` reads the
   application session's. Both `Value: ''`. This is what rules out the TLS
   alternative, which also passes scenarios 1–4 on `mysql:8.0`.
5. **connectionUri unchanged** (scenario 4): `new URL(container.connectionUri)`
   has `protocol === 'mysql:'`, `search === ''`, `username ===
   container.username`, `Number(port) === container.port`.
6. **Manifests.** `packages/mysql/package.json`: `version` `2.0.3`,
   `peerDependencies.mysql2` `>=3.0.0`, `devDependencies.mysql2` `^3.26.6`;
   root `package.json` `devDependencies.mysql2` `^3.26.6`;
   `package-lock.json` resolves `node_modules/mysql2` to 3.26.6.
7. **Low end of the peer range.** With Docker running,
   `npm i --no-save mysql2@3.0.0 -w packages/mysql` (the workspace flag is
   required: `packages/mysql` has its own `mysql2` devDependency, so a
   root-level install leaves a nested 3.26.x copy that `dist/` and the tests
   load first), then
   `npm run build && npx vitest run --project mysql --reporter=verbose` is
   green with every mysql test passed and none skipped (21 at the time of
   writing: 15 Docker, 6 Docker-free) (the "not recognised"
   path runs, and scenario 3 discriminates). Then `npm ci` restores the
   lockfile. Repeat with 3.25.0. Record both runs in the PR.
8. **Docs.** `packages/mysql/README.md` and `docs/api-surface.md` carry the
   text of the docs requirement; `npm run format:check` is clean.
9. **Gate.** `npm run check` with Docker running, so the mysql project
   really executes (not skipped).

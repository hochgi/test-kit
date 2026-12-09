# S3 presigner adapter

Current truth for `createProbedPresignerAdapter` and `parsePresignedUrl` in
`@hochgi/test-kit-s3` (`packages/s3/src/presigner`).

Folded from the GH-19 delta, preserved at
`docs/internal/archive/2026-11-29-GH-19-s3-presigner-forward/delta.md`.

**Semver.** Minor. `@hochgi/test-kit-s3` goes `2.0.3 → 2.1.0`. The surface widens: `PresignCall` / `PresignPendingCall` gain `client`, the presigner probe
and its selections gain `forward()` / `drainAndForward()`, the pending call
gains `forward()`, and the package root gains `parsePresignedUrl` and its
result type. One type-level break: `client` is a required field, so
hand-built `PresignCall` literals must add it (CHANGELOG migration note).
No existing call changes behaviour: with no rule, a presign call
still parks. No other package changes; the `@hochgi/test-kit` peer range stays
`^2.0.0`.

Scope: `packages/s3`, presigner only. The S3 client adapter
(`createProbedS3Adapter`) and its in-memory backing are untouched.

The Goldilocks boundary stays at `getSignedUrl`. On forward the SDK's real
signer runs. Nothing below it is faked and no part of signing is reimplemented
in the kit. A test controls only *which* client, command and options go in, and
reads the URL that comes out.

## Requirements

### Requirement: Presign calls record the signing client
`PresignCall` SHALL carry `readonly client: S3Client` next to `commandName`,
`commandInput` and `options`, and `PresignPendingCall` SHALL expose the same
`client`. `client` SHALL be the exact object passed as the first argument of
`adapter.signUrl` (identity, not a copy). `S3Client` SHALL be a type-only
import from `@aws-sdk/client-s3`, so the field needs no cast in a test
(`await call.client.config.credentials()` typechecks).

#### Scenario: a recorded call exposes the exact client instance
- **WHEN** the application calls `presigner.adapter.signUrl(clientA, new PutObjectCommand(…), opts)`
- **THEN** the recorded call in `presigner.probe.calls` and the pending call
  returned by `expect.intercept()` both have `client` strictly equal (`toBe`)
  to `clientA`

#### Scenario: two clients are recorded separately
- **WHEN** the application signs once with `clientA` and once with `clientB`
- **THEN** `presigner.probe.calls[0].client` is `clientA` and
  `presigner.probe.calls[1].client` is `clientB`

### Requirement: Forward runs the real getSignedUrl
The presigner probe SHALL be forwardable. `always().forward()`,
`once().forward()` (on the probe and on any selection, e.g.
`probe.command(PutObjectCommand)`), `pending.forward()` and
`drainAndForward()` SHALL each settle a presign call by calling the real
`getSignedUrl` from `@aws-sdk/s3-request-presigner` with the recorded
`(client, command, options)` **verbatim**: the same client object, the
original command instance, and the same options object (or `undefined`). The
probed call SHALL resolve with the string that `getSignedUrl` resolves with.

The kit SHALL add no header-specific or option-specific logic. Every
presigning option (`expiresIn`, `signableHeaders`, `unsignableHeaders`,
`unhoistableHeaders`, `hoistableHeaders`, `signingDate`, …) and every command
input reaches the SDK as given, so hoisting and header signing are exactly
what the SDK decides.

The forward SHALL make no network call of its own. SigV4 presigning with a
real `S3Client` configured with explicit static credentials is offline
crypto.

#### Scenario: forward with fake static credentials returns a real presigned URL
- **GIVEN** `presigner.probe.always().forward()` and a real
  `new S3Client({ region: 'us-east-1', credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret', sessionToken: 'token-a' } })`
- **WHEN** the application signs `new PutObjectCommand({ Bucket: 'test-bucket', Key: 'tenants/42/x.pdf' })` with `{ expiresIn: 900 }`
- **THEN** the result parses with `new URL(…)`
- **AND** the URL contains the bucket `test-bucket` and the key path `tenants/42/x.pdf`
- **AND** `X-Amz-Expires` is `'900'`
- **AND** `X-Amz-Credential` starts with `'AKIDEXAMPLE/'`
- **AND** `X-Amz-Security-Token` is `'token-a'`

#### Scenario: no security token when the credentials carry none
- **WHEN** a forwarded call signs with static credentials that have no `sessionToken`
- **THEN** the URL has no `X-Amz-Security-Token` query parameter

#### Scenario: once().forward() and pending.forward() also sign for real
- **WHEN** a call is settled by `probe.command(PutObjectCommand).once().forward()`,
  and a second call is captured with `expect.intercept()` and settled with
  `pending.forward()`
- **THEN** both probed calls resolve with presigned URLs whose
  `X-Amz-Credential` starts with the client's access key id

#### Scenario: drainAndForward signs every parked call
- **WHEN** two calls park with no rule and the test calls `probe.drainAndForward()`
- **THEN** both probed calls resolve with presigned URLs

#### Scenario: two clients produce two different credentials
- **GIVEN** `always().forward()` and two real `S3Client`s with different static access key ids
- **WHEN** the application signs one command with each client
- **THEN** the two URLs have different `X-Amz-Credential` values, and each one
  starts with its own client's access key id

#### Scenario: plain-header inputs are signed headers (pass-through)
- **GIVEN** `always().forward()` and a real client with `requestChecksumCalculation: 'WHEN_REQUIRED'`
- **WHEN** the application signs `PutObjectCommand({ …, ContentType: 'application/pdf', ContentLength: 10, IfNoneMatch: '*' })`
  with `{ expiresIn: 900, signableHeaders: new Set(['content-type']) }`
- **THEN** `X-Amz-SignedHeaders`, split on `;`, contains `content-type`,
  `content-length`, `if-none-match` and `host`

#### Scenario: an x-amz-* input is hoisted to a signed query parameter by default (pass-through)
- **GIVEN** `always().forward()` and a real client with `requestChecksumCalculation: 'WHEN_REQUIRED'`
- **WHEN** the application signs `PutObjectCommand({ …, ChecksumCRC64NVME: 'AAAAAAAAAAA=' })` with `{ expiresIn: 900 }`
- **THEN** the URL has a `x-amz-checksum-crc64nvme` query parameter equal to `'AAAAAAAAAAA='`
- **AND** `X-Amz-SignedHeaders` does not contain `x-amz-checksum-crc64nvme`

#### Scenario: an x-amz-* input listed in unhoistableHeaders stays a signed header (pass-through)
- **WHEN** the same command is signed with
  `{ expiresIn: 900, unhoistableHeaders: new Set(['x-amz-checksum-crc64nvme']) }`
- **THEN** `X-Amz-SignedHeaders` contains `x-amz-checksum-crc64nvme`
- **AND** the URL has no `x-amz-checksum-crc64nvme` query parameter

#### Scenario: a rejecting getSignedUrl rejects the probed call with the same error
- **GIVEN** `always().forward()` and a real `S3Client` whose `credentials` is a
  provider that rejects with `boom`
- **WHEN** the application signs any command
- **THEN** the probed call rejects with that same error object (`toBe(boom)`)

### Requirement: The presigner peer stays optional and loads lazily
`@aws-sdk/s3-request-presigner` SHALL remain an optional peer dependency.
The package SHALL load it at runtime only when a presign call is forwarded,
via dynamic `import()`. Importing `@hochgi/test-kit-s3`, creating either
adapter, and settling presign calls with `answer` / `answerWith` / `reject`
SHALL NOT require it to be installed. A forward when it cannot be loaded SHALL
reject the probed call with a plain `Error` whose message names
`@aws-sdk/s3-request-presigner` and the command name, and whose `cause` is the
original import error.

#### Scenario: forward without the optional peer rejects with a clear error
- **GIVEN** `@aws-sdk/s3-request-presigner` cannot be imported (`vi.doMock` makes the import throw)
- **WHEN** a call is forwarded
- **THEN** the probed call rejects with an `Error` whose message contains
  `@aws-sdk/s3-request-presigner` and `PutObjectCommand`

#### Scenario: answering does not need the optional peer
- **GIVEN** `@aws-sdk/s3-request-presigner` cannot be imported
- **WHEN** a call is settled with `always().answer('https://x')`
- **THEN** the probed call resolves with `'https://x'`

### Requirement: The default rule stays park
`createProbedPresignerAdapter` SHALL install no default rule. Forwarding is
opt-in only. A presign call with no matching rule SHALL park until the test
settles it, or until the safety timeout, exactly as before this change.

#### Scenario: with no rule a call still parks
- **WHEN** the application calls `signUrl` and no rule is installed
- **THEN** the probed call is still pending after the test yields to the event
  loop, and `expect.intercept()` captures it unsettled

### Requirement: parsePresignedUrl reads a presigned S3 URL for assertions
`@hochgi/test-kit-s3` SHALL export a pure, dependency-free
`parsePresignedUrl(url: string | URL): ParsedPresignedUrl` and the type
`ParsedPresignedUrl`:

```ts
interface ParsedPresignedUrl {
    readonly bucket: string;
    readonly key: string;
    readonly expiresIn: number;
    readonly signedHeaders: readonly string[];
    readonly credential: {
        readonly accessKeyId: string;
        readonly date: string;     // yyyymmdd from the credential scope
        readonly region: string;
        readonly service: string;
    };
    readonly securityToken: string | undefined;
    readonly signingDate: string;  // raw X-Amz-Date, e.g. 20261129T120000Z
    readonly hoisted: Readonly<Record<string, string>>;
}
```

- **Bucket and key.** If the host matches `<bucket>.s3[.-]…`, the URL is
  virtual-hosted: `bucket` is the host part before the last `.s3.` / `.s3-`, and `key`
  is the whole path without its leading `/`. Otherwise it is path-style:
  `bucket` is the first path segment and `key` is the rest, without the
  separating `/`. A path-style URL with no key gives `key: ''`. Custom endpoints
  (`localhost:4566`, MinIO) therefore parse as path-style. `bucket` and `key`
  are percent-decoded.
- **`expiresIn`** is `X-Amz-Expires` as a number.
- **`signedHeaders`** is `X-Amz-SignedHeaders` split on `;`, in URL order.
- **`credential`** is `X-Amz-Credential` split on `/` as
  `<accessKeyId>/<date>/<region>/<service>/aws4_request`.
- **`securityToken`** is `X-Amz-Security-Token`, or `undefined` when absent.
- **`signingDate`** is `X-Amz-Date`, unchanged.
- **`hoisted`** holds every query parameter whose name starts with `x-amz-`
  (any case), except the seven SigV4 parameters `X-Amz-Algorithm`,
  `X-Amz-Credential`, `X-Amz-Date`, `X-Amz-Expires`, `X-Amz-SignedHeaders`,
  `X-Amz-Signature` and `X-Amz-Security-Token` (matched case-insensitively).
  Keys keep the case they have in the URL. Values are decoded. The signature
  is not returned anywhere.
- **Errors.** When any of `X-Amz-Credential`, `X-Amz-Date`, `X-Amz-Expires` or
  `X-Amz-SignedHeaders` is missing, it SHALL throw an `Error` whose message
  names the missing parameter and says the URL is not a presigned S3 URL. It
  SHALL also throw when `X-Amz-Expires` is not a non-negative integer, or when
  `X-Amz-Credential` does not have the five `/`-separated parts. An unparseable
  string throws the `URL` constructor's error.

#### Scenario: round-trips a virtual-hosted URL
- **WHEN** `parsePresignedUrl` reads
  `https://my-bucket.s3.eu-west-1.amazonaws.com/a/b.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD&X-Amz-Credential=AKID%2F20261129%2Feu-west-1%2Fs3%2Faws4_request&X-Amz-Date=20261129T120000Z&X-Amz-Expires=900&X-Amz-Security-Token=tok&X-Amz-Signature=abc&X-Amz-SignedHeaders=content-length%3Bhost&x-amz-checksum-crc64nvme=AAAAAAAAAAA%3D&x-id=PutObject`
- **THEN** it returns `bucket: 'my-bucket'`, `key: 'a/b.pdf'`, `expiresIn: 900`,
  `signedHeaders: ['content-length', 'host']`,
  `credential: { accessKeyId: 'AKID', date: '20261129', region: 'eu-west-1', service: 's3' }`,
  `securityToken: 'tok'`, `signingDate: '20261129T120000Z'` and
  `hoisted: { 'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD', 'x-amz-checksum-crc64nvme': 'AAAAAAAAAAA=' }`
  (`x-id` is not `x-amz-*`, so it is not in `hoisted`)

#### Scenario: round-trips a path-style URL
- **WHEN** `parsePresignedUrl` reads the same query on
  `https://s3.us-east-1.amazonaws.com/b/tenants/42/x.pdf`
- **THEN** `bucket` is `'b'` and `key` is `'tenants/42/x.pdf'`

#### Scenario: a custom endpoint parses as path-style
- **WHEN** it reads `http://localhost:4566/my-bucket/k.txt?…`
- **THEN** `bucket` is `'my-bucket'` and `key` is `'k.txt'`

#### Scenario: decodes a key with encoded characters
- **WHEN** it reads a URL whose path is `/a%20b/%C3%BC%2Bx.pdf` on a virtual-hosted host
- **THEN** `key` is `'a b/ü+x.pdf'`

#### Scenario: no security token
- **WHEN** it reads a presigned URL without `X-Amz-Security-Token`
- **THEN** `securityToken` is `undefined`

#### Scenario: round-trips a URL produced by forward
- **GIVEN** a URL returned by a forwarded call (real `getSignedUrl`)
- **THEN** `parsePresignedUrl` returns the bucket, key, `expiresIn`, access key
  id, region, security token and signed headers that went in

#### Scenario: rejects a URL that is not presigned
- **WHEN** it reads `https://my-bucket.s3.amazonaws.com/k` (no SigV4 query)
- **THEN** it throws an `Error` whose message names `X-Amz-Credential`

#### Scenario: rejects a malformed X-Amz-Expires or X-Amz-Credential
- **WHEN** `X-Amz-Expires` is `'soon'`, or `X-Amz-Credential` is `'AKID'`
- **THEN** it throws an `Error` naming that parameter

### Requirement: Presigner docs and release
`packages/s3/README.md` and `docs/api-surface.md` ("Presigner Adapter API")
SHALL NOT claim that real signing needs real credentials or that the
presigner has no backing for `forward`. They SHALL document:

- `call.client` on `PresignCall` / `PresignPendingCall`;
- opt-in forwarding to the real `getSignedUrl` (default stays park), with
  the optional-peer and missing-peer error;
- that `forward` needs a real SDK `S3Client` with explicit credentials, and
  that passing the probed S3 adapter's client is not supported: it has no
  credentials, so the default credential chain (env vars, `~/.aws`, IMDS)
  would run, which is non-deterministic and can reach the network;
- the hoisting note: by default the SDK moves `x-amz-*` headers into the query
  string, where they are signed but not listed in `X-Amz-SignedHeaders`.
  Callers that need one sent as a header pass it in `unhoistableHeaders`.
  `content-type` is signed only when listed in `signableHeaders`;
- `parsePresignedUrl` and `ParsedPresignedUrl`;
- the forwardable types (`ForwardableProbe` / `ForwardableSelection` /
  `ForwardablePendingCall`).

The presigner surface shipped in `@hochgi/test-kit-s3` 2.1.0.
`packages/s3/CHANGELOG.md` SHALL keep its hand-written `## 2.1.0` entry
listing the additions. The missing 2.0.x entries stay out of scope. Later
releases add their own entries above it (2.2.0: `serveS3`, see `s3-serve.md`).

The test-file header of `packages/s3/test/integration/probed-presigner.test.ts`
and the factory comment in `packages/s3/src/presigner/factory.ts` SHALL NOT say
that forward fails or that the presigner has no backing. They state that a
call with no rule parks and that an explicit forward signs for real.

#### Scenario: no "needs real credentials" claim remains
- **WHEN** `packages/s3/README.md`, `docs/api-surface.md`,
  `packages/s3/src/presigner/factory.ts` and
  `packages/s3/test/integration/probed-presigner.test.ts` are read
- **THEN** none says that presigning needs real credentials, that the
  presigner's `forward` has no backing, or that default forward fails loudly

#### Scenario: package version and changelog
- **WHEN** `packages/s3/package.json` and `packages/s3/CHANGELOG.md` are read
- **THEN** the version is on 2.x at or above `2.1.0` and the CHANGELOG has a
  `## 2.1.0` heading

## Flow

```mermaid
sequenceDiagram
    participant App as Application (SUT)
    participant A as presigner.adapter.signUrl
    participant P as Probe (rules)
    participant SDK as @aws-sdk/s3-request-presigner
    App->>A: signUrl(client, command, options)
    A->>P: record { commandName, commandInput, options, client }
    alt no rule
        P-->>App: parks until the test settles it
    else answer / reject
        P-->>App: test value / test error
    else forward (always / once / pending / drainAndForward)
        P->>SDK: await import() (lazy)
        alt peer missing
            SDK-->>App: reject Error naming the package (cause = import error)
        else peer present
            P->>SDK: getSignedUrl(client, command, options) verbatim
            SDK-->>App: real presigned URL, or the SDK's own rejection
        end
    end
```

## Decisions (rung recorded)

| Decision | Outcome | Rung |
| --- | --- | --- |
| Record the client | `client: S3Client` (type-only), identity of the `signUrl` arg | Issue (Settled details) |
| Probe type | `ForwardableProbe` / `ForwardableSelection` / `ForwardablePendingCall`, `drainAndForward()` included | Issue (Settled details); core `createProbeRoot({ forwardable: true })` + `makeForwardablePending` are the mechanism, as in `s3-client/factory.ts` |
| Default rule | None; calls park | Source (current factory) + issue |
| Forward arguments | `(client, command, options)` passed verbatim; no header logic | Issue |
| Lazy peer load | dynamic `import()` on forward only | Issue; precedent `pg-kysely/src/factory.ts` lazy-imports `kysely-pglite-dialect` |
| Missing-peer error | plain `Error`, message names package + command, `cause` = import error | Issue (names package); command name + plain `Error` follow `errors.unsupportedForward` style |
| Probed S3 adapter's client | not supported for forward; documented | Issue (Settled details) |
| `content-type` signing | Signed only when in `signableHeaders` (observed: real `getSignedUrl` 3.1033 leaves it out of `X-Amz-SignedHeaders` by default). The pass-through scenario passes `signableHeaders: new Set(['content-type'])`. `ContentLength` / `IfNoneMatch` are signed by default | Issue says the kit is pass-through and options reach the SDK as given; the observed SDK behaviour sets the scenario's inputs. This corrects the issue's acceptance bullet listing ContentType without `signableHeaders` |
| Hoisting | `x-amz-*` hoisted by default; kept as a header via `unhoistableHeaders`. Both asserted | Issue (Settled details); observed SDK behaviour matches |
| `X-Amz-Content-Sha256` | Appears in `hoisted` (it is `x-amz-*` and not one of the seven SigV4 params) | Agreed default (4), applied literally |
| parsePresignedUrl field semantics | `signingDate` / `credential.date` raw; virtual-hosted iff `<bucket>.s3[.-]`; throws on missing SigV4 params; `hoisted` rule; root export | Agreed defaults (1)–(5) with the user |
| parsePresignedUrl malformed `X-Amz-Expires` / `X-Amz-Credential` | throws, naming the parameter | Extension of agreed default (3): a malformed required param is as unusable as a missing one |
| Version | `2.1.0`, hand-written CHANGELOG entry | Issue (Settled details) |

Doc/code discrepancy noted: `packages/s3/CHANGELOG.md` tops out at `## 1.1.0`
while the package is at `2.0.3`. Left alone per the issue.

## Out of scope (deferred)

| Item | Consequence of deferring |
| --- | --- |
| Forwarding with the probed S3 adapter's client | Tests pass a real `S3Client` with explicit credentials for forwarded presigns |
| A local backing that fakes signing | None; the real signer is cheap and offline |
| Missing 2.0.x CHANGELOG entries | CHANGELOG history stays incomplete before 2.1.0 |
| Parsing non-S3 or SigV4a presigned URLs in `parsePresignedUrl` | Those URLs throw or parse partially; S3 SigV4 is the only target |

## Acceptance mapping

1. `presigner.probe.calls[i].client` and the intercepted pending call's
   `client` (`packages/s3/test/integration/probed-presigner.test.ts`).
2. The string a forwarded `signUrl` resolves with, read through `new URL` /
   `URLSearchParams` (same file): bucket/key, `X-Amz-Expires`,
   `X-Amz-Credential`, `X-Amz-Security-Token`, `X-Amz-SignedHeaders`, the
   `x-amz-checksum-crc64nvme` query parameter.
3. The probed call's rejection value for a throwing credentials provider and
   for a missing peer (`vi.doMock`) (same file, or a sibling integration file
   if module mocking needs isolation).
4. Pending state of an unruled call (same file).
5. `parsePresignedUrl` return values and thrown errors
   (`packages/s3/test/unit/parse-presigned-url.test.ts`).
6. File contents of the README, `docs/api-surface.md`, the factory comment,
   the test header, `package.json` version and CHANGELOG first heading
   (reviewed in phase 4; no test required).

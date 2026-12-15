# @hochgi/test-kit-s3

## 2.2.1

### Fixed

- The published types no longer import `@aws-sdk/types`, which this package
  never declared. `PresignCall.options` and `PresignPendingCall.options` are
  now typed from the third parameter of `getSignedUrl`
  (`@aws-sdk/s3-request-presigner`). That is the same
  `RequestPresigningArguments | undefined` as before. Under strict layouts,
  such as pnpm with `hoist: false` or Yarn PnP, the old import failed to
  resolve (`TS2307`, or `any` with `skipLibCheck`).

## 2.2.0

### Added

- `serveS3(options)`: an opt-in loopback S3 endpoint (`http://127.0.0.1:<port>`)
  that serves presigned URLs minted by the real `getSignedUrl` for
  `PutObject`, `GetObject` and `HeadObject`. Each request goes through
  fifteen checks, in order, each answered with S3's status and code:
  well-formed SigV4 query parameters (credential scope for `s3` on the
  `X-Amz-Date` day, a real UTC `X-Amz-Date`, no repeated parameter), access
  key, SigV4 query signature, unsigned `x-amz-*` headers, expiry against
  the rig's clock or a `clock` option, method, path, bucket, then for a PUT
  no chunked `Transfer-Encoding` (501 `NotImplemented`), a `Content-Length`
  (411 `MissingContentLength`), the body length, a well-formed
  `Content-MD5` (400 `InvalidDigest`), and `Content-MD5` and
  `x-amz-checksum-*` matching the body (400 `BadDigest`). An admitted
  request becomes one `s3.adapter.send(command)`, so rules, `expect.*` and
  `calls` on `s3.probe` apply to HTTP callers. A rejected call answers its
  `$metadata.httpStatusCode` when that is an integer from 300 to 599, else
  500; any other failure inside the endpoint answers 500 `InternalError`,
  and a request Node cannot parse answers 431 for oversized headers and 400
  for any other parse error (Node's default answers 408 for a request
  timeout and 413 for a chunk-extension overflow). `serveS3` rejects with the
  listen error (e.g. `EADDRINUSE`) when `port` is taken. Attach it with
  `await rig.attach(serveS3({ ... }))`.
- The types `ServeS3Options`, `S3Endpoint` (a `ProbedResource` with `url`)
  and `S3ObjectCreatedEvent` (the `ObjectCreated:Put` record passed to the
  optional `onObjectCreated` callback after each successful PUT; its
  `s3.object.key` is form-urlencoded per `/` segment, as `URLSearchParams`
  serializes).
- `Body.transformToWebStream()` on `GetObject` bodies from the in-memory
  backing: a `ReadableStream<Uint8Array>` over the stored bytes.

### Changed

- A `GetObject` `Body` from the in-memory backing can be read once, as with
  the SDK. `transformToByteArray`, `transformToString` and
  `transformToWebStream` share one "transformed" flag: after any one of
  them, every later call to any of the three throws (the async ones reject)
  `The stream has already been transformed.`. `transformToWebStream()`
  throws `The stream has been consumed by other callbacks.` once the
  `Readable` is flowing (piped, resumed, or given a `data` listener). Each
  `GetObject` still returns a fresh `Body`. Before, the two helpers could be
  called any number of times, which the SDK's cannot; code that read one
  `Body` twice already failed against real S3.
- Peer `@hochgi/test-kit` floor `^2.0.0` → `^2.1.0`: the documented
  `rig.attach(serveS3(...))` needs core 2.1's `attach`, which also accepts a
  lifecycle-only `ProbedResource`.

### Migration

- Read a `Body` once and keep the bytes, or send another `GetObject`.

### Unchanged

- Nothing listens unless a test calls `serveS3`. Importing the package and
  creating or using either adapter in-process start no server. No new
  runtime dependency or peer.

## 2.1.0

### Added

- Presign calls record the signing client: `PresignCall` and
  `PresignPendingCall` gain `readonly client: S3Client`, the exact object
  passed as the first argument of `signUrl`.
- The presigner probe is forwardable (`ForwardableProbe` /
  `ForwardableSelection` / `ForwardablePendingCall`): `always().forward()`,
  `once().forward()`, `pending.forward()` and `drainAndForward()` call the
  real `getSignedUrl` from `@aws-sdk/s3-request-presigner` with the recorded
  client, command and options verbatim. Use a real `S3Client` with explicit
  credentials; signing is offline.
- `@aws-sdk/s3-request-presigner` stays an optional peer, loaded lazily on
  forward only. A forward without it rejects with an `Error` naming the
  package and the command (`cause` = the import error).
- `parsePresignedUrl(url)` and the `ParsedPresignedUrl` type: a pure reader
  for presigned S3 URLs (bucket, key, `expiresIn`, signed headers,
  credential scope, security token, signing date, hoisted `x-amz-*` query
  parameters).

### Migration

- `PresignCall` / `PresignPendingCall` gained a required `client` field, so
  hand-built `PresignCall` literals (custom fakes) need `client` added.

### Unchanged

- The presigner still installs no default rule: a call with no rule parks
  until the test settles it.

## 1.1.0

### Behaviour change — body-derived ETags

ETag is now the MD5 of the stored body (quoted), matching real AWS
semantics for non-multipart objects. Previously it was a stable string
derived from the key, so rewriting a key with different bytes kept the
same ETag.

**Migration:** if a test pinned a key-derived ETag value, recompute it as
`"${createHash('md5').update(body).digest('hex')}"` (or assert relative
equality / inequality instead of absolute values).

### Added

- `MaxKeys` is silently capped at 1000 (real S3); values above 1000 no
  longer return oversized pages.
- Conditional requests: `IfMatch` / `IfNoneMatch` on Get/Head/Put
  (`PreconditionFailed` 412, `NotModified` 304).

### Not in this release

- Object versioning / `VersionId` — deferred; would require reshaping
  the per-key store.

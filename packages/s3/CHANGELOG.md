# @hochgi/test-kit-s3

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

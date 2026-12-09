# GH-33 s3: serve presigned URLs over HTTP (serveS3), with expiry on the rig's clock

Applies to: docs/internal/spec/s3-serve.md (new capability file, created on fold)
Also modifies: docs/internal/spec/s3-backing.md,
docs/internal/spec/core-public-api.md
Packet: none (run started from the issue; `serveS3` adds no adapter and no
probe, it drives the existing S3 adapter. Precedent: GH-19 also ran from its issue)
Ticket: https://github.com/hochgi/test-kit/issues/33

**Semver.** Two minors.

- `@hochgi/test-kit` goes `2.0.5 → 2.1.0`. `Rig.attach` widens: it also accepts
  a `ProbedResource` (`reset()` + `close()`) that has no `adapter` / `probe`.
  Every existing call site and every hand-written `Rig` implementation that
  compiled against 2.0.x still compiles (checked with `tsc --strict`, TS 5.8,
  before this spec was written).
- `@hochgi/test-kit-s3` goes `2.1.0 → 2.2.0`. Added: `serveS3`, its option,
  endpoint and event types, and `Body.transformToWebStream()`. Changed (a fix,
  called out in the CHANGELOG): a `GetObject` `Body` from the in-memory backing
  can be read once, as with the SDK. Code that reads one `Body` twice fails
  against real S3 already; it now fails in tests too. Its
  `@hochgi/test-kit` peer floor goes `^2.0.0 → ^2.1.0`, because the documented
  `rig.attach(serveS3(...))` needs the widened `attach`.
- No other package changes. No new runtime dependency and no new peer anywhere.

**Opt-in.** Nothing listens unless a test calls `serveS3`. Importing
`@hochgi/test-kit-s3`, creating `createProbedS3Adapter`, or using it in-process
starts no server, exactly as before.

**Goldilocks boundary.** The SUT here is handed a presigned URL and talks HTTP to
it; the URL protocol *is* the boundary, so there is no typed seam to probe in
front of it. `serveS3` is not transport interception (it patches no `fetch`, no
`http.request`, no global); it is a real loopback listener that turns each
request into a command on the probed S3 adapter. The probe stays the test
handle: rules, `expect.*` and `calls` apply to HTTP callers unchanged.

## ADDED Requirements

### Requirement: serveS3 starts a loopback S3 endpoint over a probed S3 adapter
`@hochgi/test-kit-s3` SHALL export
`serveS3(options: ServeS3Options): Promise<S3Endpoint>` and the types
`ServeS3Options`, `S3Endpoint` and `S3ObjectCreatedEvent`.

```ts
interface ServeS3Options {
    readonly harness: Rig;
    readonly s3: ProbedS3Adapter;
    /** Secret access key for an access key id; undefined → 403 InvalidAccessKeyId. */
    readonly credentials: (accessKeyId: string) => string | undefined;
    /** Defaults to harness.clock. */
    readonly clock?: Clock;
    /** Defaults to 0 (a free port). */
    readonly port?: number;
    readonly onObjectCreated?: (event: S3ObjectCreatedEvent) => void | Promise<void>;
}

interface S3Endpoint extends ProbedResource {
    /** `http://127.0.0.1:<port>`, no trailing slash. */
    readonly url: string;
    reset(): Promise<void>; // no-op (the S3 adapter owns the store)
    close(): Promise<void>;
}
```

The promise SHALL resolve once the server listens on `127.0.0.1` at `port`,
and SHALL reject with the listen error (e.g. `EADDRINUSE`) when it cannot.
`serveS3` SHALL NOT call `rig.attach` itself (registration is the caller's,
as for every factory).

#### Scenario: no listener exists until serveS3 is called
- **GIVEN** the `TCPServerWrap` entries of `process.getActiveResourcesInfo()` are counted
- **WHEN** a test imports `@hochgi/test-kit-s3`, creates and attaches
  `createProbedS3Adapter`, and puts and gets an object in-process
- **THEN** the count is unchanged
- **AND** after `await rig.attach(serveS3({ ... }))` the count is one higher

#### Scenario: url is a loopback http origin
- **WHEN** `serveS3` resolves with no `port`
- **THEN** `endpoint.url` matches `^http://127\.0\.0\.1:\d+$` and the port is not `0`

#### Scenario: a port in use rejects
- **GIVEN** a throwaway listener holding a port
- **WHEN** `serveS3({ ..., port })` is called with that port
- **THEN** it rejects with an error whose `code` is `EADDRINUSE`, and no listener is left behind

#### Scenario: an explicit port is used
- **GIVEN** a port known to be free (taken from a throwaway listener, then released)
- **WHEN** `serveS3({ ..., port })` resolves
- **THEN** `endpoint.url` ends with `:<port>`

### Requirement: The endpoint closes with the rig
`endpoint.close()` SHALL stop listening and destroy every open socket,
including one whose request is waiting on a parked probe call, then resolve.
A second `close()` SHALL resolve without error. `rig.close()` SHALL close an
attached endpoint. `endpoint.reset()` SHALL resolve and change nothing.

#### Scenario: close stops listening
- **WHEN** `await endpoint.close()`
- **THEN** a `fetch` to `endpoint.url` rejects (connection refused)
- **AND** the `TCPServerWrap` count is back to its value before `serveS3`
- **AND** a second `await endpoint.close()` resolves

#### Scenario: close drops a request held by a parked call
- **GIVEN** `s3.probe.command(GetObjectCommand).once().park()` and a GET in flight
- **WHEN** `await endpoint.close()`
- **THEN** the in-flight `fetch` rejects, and `close()` resolved without waiting for the parked call

#### Scenario: rig.close closes an attached endpoint
- **GIVEN** `const endpoint = await rig.attach(serveS3({ ... }))`
- **WHEN** `await rig.close()`
- **THEN** a `fetch` to `endpoint.url` rejects

### Requirement: SDK-minted presigned URLs work end to end
A URL minted by the real `getSignedUrl` (directly, or forwarded through
`createProbedPresignerAdapter`) with a client
`new S3Client({ region, credentials, endpoint: endpoint.url, forcePathStyle: true })`
SHALL be served for `PutObjectCommand`, `GetObjectCommand` and
`HeadObjectCommand`, when the caller sends the method, the headers the URL
signed, and (for PUT) the body.

Requests are path-style: `/<bucket>/<key>`. The key is the percent-decoded
remainder of the path after the bucket segment.

**Scenario convention (all serveS3 scenarios in this delta).** Unless a
scenario says otherwise, the signing client is a real `S3Client` with static
credentials, `endpoint: endpoint.url`, `forcePathStyle: true` and
`requestChecksumCalculation: 'WHEN_REQUIRED'`, and "a valid PUT / GET" means a
URL it minted, used with exactly the headers it signed.

- **PUT** SHALL answer `200` with an `ETag` header and an empty body, and the
  object SHALL then be readable in-process through `s3.adapter`.
- **GET** SHALL answer `200` with the object's bytes, `Content-Type` (the
  stored one, `binary/octet-stream` when none was stored), `Content-Length`
  (the number of body bytes), `ETag`, `Last-Modified` (HTTP date) and one
  `x-amz-meta-<name>` header per stored metadata entry.
- **HEAD** SHALL answer the same status and headers as GET, with no body.

#### Scenario: upload then download, through the presigner adapter
- **GIVEN** `presigner.probe.always().forward()` and a client aimed at `endpoint.url`
- **WHEN** a PUT URL for `uploads/a b/ü+x.pdf` with `ContentType: 'application/pdf'`,
  signed with `signableHeaders: new Set(['content-type'])`, is used with that header and some bytes
- **AND** a GET URL for the same key is fetched
- **THEN** the PUT answers `200` with an `ETag` equal to the quoted MD5 of the bytes
- **AND** the GET answers `200` with those bytes, `Content-Type: application/pdf`,
  `Content-Length` equal to their length, the same `ETag`, and a `Last-Modified` header
- **AND** in-process `s3.adapter.send(new GetObjectCommand(...))` returns the same bytes

#### Scenario: a checksum kept as a signed header
- **WHEN** a PUT URL is signed for `ChecksumCRC64NVME: <crc64nvme of the bytes>` with
  `unhoistableHeaders: new Set(['x-amz-checksum-crc64nvme'])`
- **AND** the caller sends that header and the bytes
- **THEN** the PUT answers `200`

#### Scenario: metadata round-trips
- **WHEN** a PUT URL is signed for `Metadata: { owner: 'u1' }` (hoisted by default) and used
- **THEN** a GET answers with header `x-amz-meta-owner: u1`

#### Scenario: no stored content type
- **WHEN** an object is PUT without a `Content-Type` header and then fetched
- **THEN** the GET answers `Content-Type: binary/octet-stream`

#### Scenario: HEAD has headers and no body
- **WHEN** a HEAD URL (from `HeadObjectCommand`) is fetched for a stored object
- **THEN** it answers `200` with the same `Content-Type`, `Content-Length` and `ETag` as GET, and an empty body

### Requirement: Response overrides on GET and HEAD
A GET or HEAD whose query carries `response-content-type`,
`response-content-disposition`, `response-content-language`,
`response-content-encoding`, `response-cache-control` or `response-expires`
SHALL answer with the matching header (`Content-Type`, `Content-Disposition`,
`Content-Language`, `Content-Encoding`, `Cache-Control`, `Expires`) set to that
value, overriding the stored one.

#### Scenario: content disposition and type overrides
- **WHEN** a GET URL is signed for `ResponseContentDisposition: 'attachment; filename="x.pdf"'`
  and `ResponseContentType: 'application/octet-stream'` on an object stored as `application/pdf`
- **THEN** the response has `Content-Disposition: attachment; filename="x.pdf"` and
  `Content-Type: application/octet-stream`

### Requirement: The endpoint refuses what S3 refuses
The endpoint SHALL check each request in this order and answer the first
failure with S3's status and error code. Error responses (except to HEAD and
`304`) SHALL have `Content-Type: application/xml` and an S3 XML error body
`<?xml version="1.0" encoding="UTF-8"?><Error><Code>…</Code><Message>…</Message>…</Error>`.
A HEAD error SHALL have the status and no body.

| # | Check | On failure |
| --- | --- | --- |
| 1 | The request has no `Authorization` header | 501 `NotImplemented` (header SigV4 auth is not served) |
| 2 | The query has `X-Amz-Algorithm` or `X-Amz-Signature` (else anonymous) | 403 `AccessDenied` |
| 3 | `X-Amz-Algorithm` is `AWS4-HMAC-SHA256`; `X-Amz-Credential` has five `/` parts, its service part is `s3` and its date part equals the date of `X-Amz-Date`; `X-Amz-Date` is `YYYYMMDDTHHMMSSZ` and a real UTC instant; `X-Amz-Expires` is a non-negative integer; `X-Amz-SignedHeaders` and `X-Amz-Signature` are present; none of the seven SigV4 parameters appears more than once | 400 `AuthorizationQueryParametersError` |
| 4 | `credentials(accessKeyId)` returns a secret | 403 `InvalidAccessKeyId` |
| 5 | The SigV4 query signature, re-derived from the method, the raw path, the canonical query without `X-Amz-Signature`, the request headers named in `X-Amz-SignedHeaders`, and `UNSIGNED-PAYLOAD`, equals `X-Amz-Signature` | 403 `SignatureDoesNotMatch` |
| 6 | Every request header whose name starts with `x-amz-` is listed in `X-Amz-SignedHeaders` | 403 `AccessDenied` (`There were headers present in the request which were not signed`) |
| 7 | `clock.now()` ≤ `X-Amz-Date` + `X-Amz-Expires` seconds, against the injected clock | 403 `AccessDenied` (`Request has expired`) |
| 8 | The method is `GET`, `HEAD` or `PUT` | 405 `MethodNotAllowed` |
| 9 | The path has a non-empty key after the bucket | 501 `NotImplemented` (bucket-level operations are not served) |
| 10 | The bucket is `s3.bucket` | 404 `NoSuchBucket` |
| 11 | PUT: the request has no `Transfer-Encoding` header (no chunked upload) | 501 `NotImplemented` (`A header you provided implies functionality that is not implemented`) |
| 12 | PUT: the request has a `Content-Length` header | 411 `MissingContentLength` |
| 13 | PUT: the body has as many bytes as `Content-Length` | 400 `IncompleteBody` |
| 14 | PUT: a `Content-MD5` header, if present, is the base64 of 16 bytes | 400 `InvalidDigest` |
| 15 | PUT: `Content-MD5` (if present) and every `x-amz-checksum-crc64nvme` / `-crc32` / `-crc32c` / `-sha256` / `-sha1` value supplied, as a header **or** a query parameter, equals that digest of the body (base64). All supplied must match; none takes precedence | 400 `BadDigest` |

`x-amz-sdk-checksum-algorithm` and `x-amz-checksum-mode` SHALL be ignored. A
request refused by checks 1–15 SHALL NOT reach `s3.adapter.send` and SHALL NOT
be recorded on `s3.probe`.

A request Node's HTTP parser cannot read (other than the short body of a PUT,
check 13 — a GET with a cut-short or malformed body is not check 13) SHALL be answered as Node answers by default — `431` for oversized
headers, `400` otherwise — with `Connection: close`, and its socket closed.

An unexpected failure inside the endpoint that is not a settlement (for
example a throwing `credentials` callback, or a header value Node cannot
write) SHALL answer `500` `InternalError` with the failure's message when the
response can still be written, and otherwise destroy the socket. No request
SHALL leave an unhandled rejection or a response that never ends.

#### Scenario: header auth is not served
- **WHEN** a request carries `Authorization: AWS4-HMAC-SHA256 ...`
- **THEN** it answers `501` with `<Code>NotImplemented</Code>`

#### Scenario: an unsigned request is anonymous
- **WHEN** a GET has no SigV4 query parameters
- **THEN** it answers `403` with `<Code>AccessDenied</Code>`

#### Scenario: a malformed SigV4 query
- **WHEN** a minted URL is used with `X-Amz-Credential` removed
- **THEN** it answers `400` with `<Code>AuthorizationQueryParametersError</Code>`

#### Scenario: an unknown access key
- **WHEN** `credentials` returns `undefined` for the URL's access key id
- **THEN** it answers `403` with `<Code>InvalidAccessKeyId</Code>`
- **AND** with the known key the same URL answers `200`

#### Scenario: a tampered key
- **WHEN** a minted GET URL's path is changed to another key
- **THEN** it answers `403` with `<Code>SignatureDoesNotMatch</Code>`

#### Scenario: a wrong secret
- **WHEN** `credentials` returns a different secret than the one that signed
- **THEN** it answers `403` with `<Code>SignatureDoesNotMatch</Code>`

#### Scenario: a tampered X-Amz-Expires
- **WHEN** a minted URL's `X-Amz-Expires` is raised
- **THEN** it answers `403` with `<Code>SignatureDoesNotMatch</Code>`

#### Scenario: a wrong signed Content-Type
- **GIVEN** a PUT URL signed for `ContentType: 'application/pdf'` with `signableHeaders: new Set(['content-type'])`
- **WHEN** it is used with `Content-Type: text/plain`
- **THEN** it answers `403` with `<Code>SignatureDoesNotMatch</Code>`

#### Scenario: a wrong signed Content-Length
- **GIVEN** a PUT URL signed for `ContentLength: 3`
- **WHEN** it is used with a 4-byte body
- **THEN** it answers `403` with `<Code>SignatureDoesNotMatch</Code>`
- **AND** with a 3-byte body it answers `200`

#### Scenario: a missing signed If-None-Match
- **GIVEN** a PUT URL signed for `IfNoneMatch: '*'`
- **WHEN** it is used without the `If-None-Match` header
- **THEN** it answers `403` with `<Code>SignatureDoesNotMatch</Code>`

#### Scenario: a changed unhoisted checksum header
- **GIVEN** a PUT URL signed with `ChecksumCRC64NVME` kept as a signed header
- **WHEN** it is used with a different `x-amz-checksum-crc64nvme` header value
- **THEN** it answers `403` with `<Code>SignatureDoesNotMatch</Code>`

#### Scenario: an unsigned x-amz header
- **WHEN** a minted PUT URL is used with an added `x-amz-meta-extra: 1` header
- **THEN** it answers `403` with `<Code>AccessDenied</Code>`

#### Scenario: a URL used with the wrong method
- **WHEN** a GET URL is used with `PUT`
- **THEN** it answers `403` with `<Code>SignatureDoesNotMatch</Code>`

#### Scenario: a method the endpoint does not serve
- **WHEN** a URL minted for `DeleteObjectCommand` is used with `DELETE`
- **THEN** it answers `405` with `<Code>MethodNotAllowed</Code>`

#### Scenario: a bucket-level path
- **WHEN** a URL minted for `ListObjectsV2Command` on `s3.bucket` is fetched
- **THEN** it answers `501` with `<Code>NotImplemented</Code>`

#### Scenario: another bucket
- **WHEN** a GET URL minted for bucket `other` is fetched
- **THEN** it answers `404` with `<Code>NoSuchBucket</Code>`

#### Scenario: a body shorter than Content-Length
- **WHEN** a raw `node:net` client sends a valid PUT with `Content-Length: 10`, writes 4 bytes and half-closes
- **THEN** it reads a `400` response whose body has `<Code>IncompleteBody</Code>`
- **AND** an in-process `GetObject` of that key rejects with `NoSuchKey`

#### Scenario: each checksum algorithm, as a signed header
- **GIVEN** for each of `CRC64NVME`, `CRC32`, `CRC32C`, `SHA256`, `SHA1`, a PUT URL signed for
  `ChecksumAlgorithm` + the matching `Checksum<ALG>` of bytes `B`, kept as a signed header
- **WHEN** it is used with that header and bytes `B`
- **THEN** it answers `200`
- **AND** when it is used with that header and different bytes of the same length, it answers `400` with `<Code>BadDigest</Code>`

#### Scenario: a checksum hoisted into the query
- **GIVEN** a PUT URL signed for `ChecksumSHA256: <sha256 of B>` with default hoisting
  (the value is a query parameter)
- **WHEN** it is used with bytes `B`
- **THEN** it answers `200`
- **AND** when it is used with other bytes, it answers `400` with `<Code>BadDigest</Code>`

#### Scenario: a default client's empty-body CRC32 refuses a non-empty upload
- **GIVEN** a client with default `requestChecksumCalculation`, whose PUT URL carries
  `x-amz-checksum-crc32=AAAAAA==`
- **WHEN** it is used with a non-empty body
- **THEN** it answers `400` with `<Code>BadDigest</Code>`
- **AND** the same command signed by a client with `requestChecksumCalculation: 'WHEN_REQUIRED'` answers `200`

#### Scenario: a refused request is not recorded
- **WHEN** a request is refused with `403 SignatureDoesNotMatch`
- **THEN** `s3.probe.calls` is empty

#### Scenario: a credential scope for another service
- **WHEN** a minted URL's `X-Amz-Credential` has its `/s3/` part replaced by `/sts/`
- **THEN** it answers `400` with `<Code>AuthorizationQueryParametersError</Code>`

#### Scenario: a credential date that is not the X-Amz-Date day
- **WHEN** a minted URL's `X-Amz-Credential` date part is changed to the next day
- **THEN** it answers `400` with `<Code>AuthorizationQueryParametersError</Code>`

#### Scenario: an impossible X-Amz-Date
- **WHEN** a minted URL's `X-Amz-Date` is replaced by `20261301T000000Z`, and separately by `20261209T235960Z`
  and the roll-over dates `20260230T000000Z` / `20260431T120000Z` / `20261209T240000Z`,
  with the `X-Amz-Credential` date part moved to the replaced value's day so only the real-instant rule can refuse it
- **THEN** it answers `400` with `<Code>AuthorizationQueryParametersError</Code>`

#### Scenario: a repeated SigV4 parameter
- **WHEN** `&X-Amz-Signature=junk` is appended to a minted URL
- **THEN** it answers `400` with `<Code>AuthorizationQueryParametersError</Code>`

#### Scenario: expiry is checked before the method and the bucket
- **GIVEN** a manual clock, and URLs signed at its time with `expiresIn: 60` for
  `DeleteObjectCommand` on `s3.bucket` and for `GetObjectCommand` on bucket `other`
- **WHEN** the clock advances `seconds(61)` and each URL is used with its method
- **THEN** both answer `403` with `<Code>AccessDenied</Code>` (not `405` / `404`)

#### Scenario: a chunked PUT
- **WHEN** a valid PUT URL is used with `fetch(url, { method: 'PUT', body: <a ReadableStream>, duplex: 'half' })`
  (sent with `Transfer-Encoding: chunked`, no `Content-Length`)
- **THEN** it answers `501` with `<Code>NotImplemented</Code>`
- **AND** an in-process `GetObject` of that key rejects with `NoSuchKey`

#### Scenario: a PUT without Content-Length
- **WHEN** a raw `node:net` client sends a valid PUT request line and headers with neither
  `Content-Length` nor `Transfer-Encoding`
- **THEN** it reads a `411` response whose body has `<Code>MissingContentLength</Code>`

#### Scenario: Content-MD5
- **GIVEN** a PUT URL signed for `ContentMD5: <base64 MD5 of B>`
- **WHEN** it is used with that header and bytes `B`
- **THEN** it answers `200`
- **AND** with that header and other bytes of the same length it answers `400` with `<Code>BadDigest</Code>`
- **AND** a valid PUT URL that did not sign `content-md5`, used with `Content-MD5: abc`, answers `400` with `<Code>InvalidDigest</Code>`

#### Scenario: a header checksum and a query checksum must both match
- **GIVEN** a PUT URL whose query carries `x-amz-checksum-sha256` of bytes `B` and whose signed
  headers include `x-amz-checksum-crc32` (via `unhoistableHeaders`)
- **WHEN** it is used with bytes `B` and the CRC32 of `B` in the header
- **THEN** it answers `200`
- **AND** with bytes `B` and a header CRC32 of other bytes (a URL signed for that value) it answers `400` with `<Code>BadDigest</Code>`

#### Scenario: refusals after the headers are not recorded either
- **WHEN** a PUT is refused with `400 BadDigest`, a chunked PUT with `501`, and a short body with `400 IncompleteBody`
- **THEN** `s3.probe.calls` is empty

#### Scenario: a malformed request that is not a short PUT body
- **WHEN** a raw client sends (a) a valid GET with `Transfer-Encoding: chunked` and chunk size `ZZ`,
  (b) a valid GET with `Content-Length: 10`, 4 bytes, then a half-close, and (c) on a keep-alive
  socket, a valid GET, then after its `200` the bytes `GARBAGE\r\n\r\n`
- **THEN** each malformed request reads `HTTP/1.1 400` with `Connection: close` and a body without `IncompleteBody`

#### Scenario: an oversized header
- **WHEN** a raw `node:net` client sends a request with a 20 000-byte header value
- **THEN** it reads a response whose status line is `HTTP/1.1 431`

#### Scenario: a throwing credentials callback
- **GIVEN** `credentials` throws `new Error('vault down')`
- **WHEN** a minted URL is fetched
- **THEN** it answers `500` with `<Code>InternalError</Code>` and `<Message>vault down</Message>`

#### Scenario: a header value Node cannot write
- **WHEN** a GET URL signed for `ResponseContentDisposition: 'attachment; filename="日本.pdf"'` is fetched for a stored object
- **THEN** it answers `500` with `<Code>InternalError</Code>` (nothing was sent before the header failed)
- **AND** no unhandled rejection is reported during the test

### Requirement: Expiry follows the injected clock
A URL SHALL be accepted while `clock.now()` ≤ `X-Amz-Date + X-Amz-Expires`
seconds and refused with `403 AccessDenied` (message `Request has expired`)
after. `clock` defaults to `harness.clock`. A URL whose `X-Amz-Date` is after
`clock.now()` SHALL NOT be refused for that.

#### Scenario: manual clock
- **GIVEN** `createRig({ clock: manualClock() })` and a GET URL signed with
  `signingDate: new Date(rig.clock.now())` and `expiresIn: 300`
- **WHEN** it is fetched, then after `await rig.clock.advance(seconds(300))`, then after
  `await rig.clock.advance(seconds(1))`
- **THEN** it answers `200`, `200`, then `403` with `<Code>AccessDenied</Code>` and a
  message containing `Request has expired`

#### Scenario: Vitest fake timers
- **GIVEN** `vi.useFakeTimers()` before `createRig()` and a GET URL signed with no `signingDate`
  and `expiresIn: 300`
- **WHEN** it is fetched, then after `await rig.clock.advance(seconds(301))`
- **THEN** it answers `200`, then `403` with `<Code>AccessDenied</Code>`

#### Scenario: an explicit clock option wins over the rig's
- **GIVEN** a rig on `realClock()` and `serveS3({ ..., clock: manualClock() })`
- **WHEN** a URL signed with `signingDate: new Date(0)` and `expiresIn: 60` is fetched,
  then fetched again after the manual clock advances `seconds(61)`
- **THEN** it answers `200`, then `403`

### Requirement: HTTP requests go through the probed adapter
Each request that passes checks 1–15 SHALL become exactly one
`s3.adapter.send(command)`:

| Method | Command | Input |
| --- | --- | --- |
| PUT | `PutObjectCommand` | `Bucket`, `Key`, `Body` (the bytes), `ContentLength`, `ContentType` (from the `Content-Type` header, when sent), `Metadata` (from `x-amz-meta-*` headers and query parameters, when any), `IfMatch` / `IfNoneMatch` (from the headers, when sent) |
| GET | `GetObjectCommand` | `Bucket`, `Key`, `IfMatch` / `IfNoneMatch` (when sent), and each `Response*` field from the overrides above (when present) |
| HEAD | `HeadObjectCommand` | as GET |

So every rule, waiter and `calls` entry on `s3.probe` applies to HTTP
callers. The response SHALL follow the call's settlement:

- **Resolved** — as above. For GET / HEAD the body bytes come from the result's
  `Body`: a `Uint8Array`, a `string` (UTF-8), an object with
  `transformToByteArray()` or `transformToString()`, a Node `Readable`, a
  web `ReadableStream`, or `undefined` (empty); any other form (e.g. an
  object-mode `Readable` of numbers) SHALL answer `500` `InternalError`. Error
  `<Message>` and `<Code>` text SHALL be XML-escaped. PUT's `ETag` header is the
  result's `ETag`, or the quoted MD5 of the body when the result has none.
- **Rejected** — status from the error's `$metadata.httpStatusCode` when it
  is an integer from 300 to 599, else 500; `<Code>` from its `name`
  (`InternalError` when the name is absent, empty or `Error`); `<Message>`
  from its `message`. Status `304` SHALL have no body.
- **Pending** (parked, or captured and not yet settled) — the HTTP response
  SHALL wait for the settlement.

#### Scenario: HTTP requests are recorded as commands
- **WHEN** one PUT and one GET are made over HTTP
- **THEN** `s3.probe.calls` has two entries, `commandName` `PutObjectCommand`
  then `GetObjectCommand`, with `input.Bucket`, `input.Key`, and for the PUT
  `input.ContentType` and `input.Body` equal to the sent bytes

#### Scenario: a probe rejection sets the HTTP status
- **GIVEN** `s3.probe.command(PutObjectCommand).once().reject(new S3ServiceException({ name: 'SlowDown', $fault: 'server', $metadata: { httpStatusCode: 503 }, message: 'Reduce your request rate.' }))`
- **WHEN** a valid PUT is made, then the same PUT again
- **THEN** the first answers `503` with `<Code>SlowDown</Code>` and `<Message>Reduce your request rate.</Message>`
- **AND** the second answers `200`

#### Scenario: an unservable Body
- **GIVEN** `once().answer({ Body: Readable.from([1, 2, 3]) })` on `GetObjectCommand`
- **WHEN** a valid GET is made
- **THEN** it answers `500` with `<Code>InternalError</Code>` and a `<Message>` naming the unservable type (`number`)

#### Scenario: error text is XML-escaped
- **GIVEN** `once().reject(new Error('a < b & "c" \'d\' > e'))`
- **WHEN** a valid GET is made
- **THEN** the body has `<Message>a &lt; b &amp; &quot;c&quot; &apos;d&apos; &gt; e</Message>`

#### Scenario: an answered HEAD with no ContentLength
- **GIVEN** `s3.probe.command(HeadObjectCommand).once().answer({})`
- **WHEN** a valid HEAD is made
- **THEN** it answers `200` with `Content-Length: 0`

#### Scenario: a plain Error is an internal error
- **GIVEN** `s3.probe.command(GetObjectCommand).once().reject(new Error('boom'))`
- **WHEN** a valid GET is made
- **THEN** it answers `500` with `<Code>InternalError</Code>` and `<Message>boom</Message>`

#### Scenario: a rejection with no name is an internal error
- **GIVEN** `s3.probe.command(GetObjectCommand).once().reject(Object.assign(new Error('nameless'), { name: '' }))`
  (core's `reject` turns a non-`Error` into `new Error(String(value))`, so an empty name is the only nameless shape that reaches the endpoint)
- **WHEN** a valid GET is made
- **THEN** it answers `500` with `<Code>InternalError</Code>` and `<Message>nameless</Message>`

#### Scenario: an out-of-range status falls back to 500
- **GIVEN** `once().reject(new S3ServiceException({ name: 'Odd', $fault: 'server', $metadata: { httpStatusCode: 0 }, message: 'x' }))`,
  and in separate cases `httpStatusCode` `1000`, `101` and `NaN`
- **WHEN** a valid GET is made
- **THEN** it answers `500` with `<Code>Odd</Code>`, and no unhandled rejection is reported

#### Scenario: an answered GET serves the answer
- **GIVEN** `s3.probe.command(GetObjectCommand).once().answer({ Body: 'stubbed', ContentType: 'text/plain' })`
- **WHEN** a valid GET is made for a key that is not stored
- **THEN** it answers `200` with body `stubbed` and `Content-Type: text/plain`

#### Scenario: a parked call holds the HTTP response
- **GIVEN** `s3.probe.command(GetObjectCommand).once().park()` and a stored object
- **WHEN** a valid GET is made
- **THEN** the `fetch` has not settled after the call shows up in `s3.probe.calls`
- **AND** after `s3.probe.drainAndForward()` it answers `200` with the stored bytes

#### Scenario: an intercepted call is settled by the test
- **WHEN** a valid GET is made while the test awaits
  `s3.probe.command(GetObjectCommand).expect.intercept({ within: seconds(1) })`
- **THEN** the `fetch` waits until `pending.forward()` and then answers `200` with the stored bytes

#### Scenario: create-only PUT
- **GIVEN** a PUT URL signed for `IfNoneMatch: '*'`, used with that header
- **WHEN** it is used once, then again
- **THEN** it answers `200`, then `412` with `<Code>PreconditionFailed</Code>`

#### Scenario: a missing key
- **WHEN** a valid GET is made for a key that is not stored
- **THEN** it answers `404` with `<Code>NoSuchKey</Code>`
- **AND** a valid HEAD for it answers `404` with no body

#### Scenario: a conditional GET
- **WHEN** a valid GET for a stored object sends `If-None-Match` equal to its ETag (signed)
- **THEN** it answers `304` with no body

### Requirement: onObjectCreated reports each successful PUT
`onObjectCreated`, when given, SHALL be called exactly once for each PUT that
answers `2xx` (including one answered by a probe rule) and never for any other
request. It SHALL be called before the HTTP response is sent; its returned
promise SHALL NOT be awaited. A throw or rejection SHALL be reported through
`console.error` and SHALL NOT change the response. `s3.object.key` SHALL be
the key with each `/`-separated segment serialized as
`application/x-www-form-urlencoded` (as `URLSearchParams` does: space → `+`,
ASCII alphanumerics and `*-._` kept, every other byte of the UTF-8 encoding
percent-encoded), joined with `/`. The event SHALL be:

```ts
interface S3ObjectCreatedEvent {
    readonly eventVersion: '2.1';
    readonly eventSource: 'aws:s3';
    readonly awsRegion: string;     // the region of the URL's credential scope
    readonly eventTime: string;     // new Date(clock.now()).toISOString()
    readonly eventName: 'ObjectCreated:Put';
    readonly s3: {
        readonly s3SchemaVersion: '1.0';
        readonly bucket: { readonly name: string; readonly arn: string }; // arn:aws:s3:::<name>
        readonly object: {
            readonly key: string;   // each '/'-separated segment form-urlencoded ('/' kept, see below)
            readonly size: number;  // body bytes
            readonly eTag: string;  // the response ETag without quotes
        };
    };
}
```

#### Scenario: one event per successful PUT
- **GIVEN** a manual clock advanced to a known time and `onObjectCreated` a spy
- **WHEN** a valid PUT of 3 bytes to `a b/ü+x.pdf` in region `eu-west-1` resolves
- **THEN** the spy was called once, before the `fetch` resolved, with `eventName: 'ObjectCreated:Put'`,
  `eventTime` equal to the clock's ISO time, `awsRegion: 'eu-west-1'`,
  `s3.bucket.name` the bucket, `s3.bucket.arn` `arn:aws:s3:::<bucket>`,
  `s3.object.key: 'a+b/%C3%BC%2Bx.pdf'`, `size: 3` and `eTag` the unquoted MD5

#### Scenario: event keys are form-urlencoded per segment
- **WHEN** valid PUTs are made to `photos/photo (1).jpg` and `a!'()*~b.txt`
- **THEN** the events' `s3.object.key` are `photos/photo+%281%29.jpg` and `a%21%27%28%29*%7Eb.txt`

#### Scenario: no event for a refused PUT
- **WHEN** a PUT answers `403`, and a create-only PUT answers `412`
- **THEN** the spy was not called

#### Scenario: a throwing callback does not change the response
- **GIVEN** `onObjectCreated` throws, and in another test returns a rejected promise
- **WHEN** a valid PUT is made
- **THEN** it answers `200` and `console.error` was called with the error

### Requirement: Endpoint docs and release
`packages/s3/README.md` SHALL gain a "Serving presigned URLs over HTTP" section
with the issue's example (using `seconds(301)`, not `{ seconds: 301 }`), and
SHALL state:

- the signing client needs `endpoint: endpoint.url` and `forcePathStyle: true`;
- **signing time vs. the clock**: under a fake clock that fakes `Date`
  (Vitest / Jest fake timers) the SDK's `X-Amz-Date` agrees with the clock on
  its own; otherwise pass `signingDate: new Date(rig.clock.now())` — required
  with `manualClock()`, which starts at 0;
- **checksums**: a default `S3Client` puts `x-amz-checksum-crc32=AAAAAA==` (an
  empty body's CRC32) in presigned PUT URLs, which real S3 and `serveS3` refuse
  for a non-empty body; sign with `requestChecksumCalculation: 'WHEN_REQUIRED'`
  or supply the real checksum;
- the checks table, the opt-in note, and the out-of-scope list below,
  including what is accepted without being validated (the credential-scope
  region, `X-Amz-Security-Token` beyond the signature over it);
- that the `x-amz-checksum-crc32=AAAAAA==` default comes from SDK versions
  whose `requestChecksumCalculation` defaults to `WHEN_SUPPORTED`, not from
  every version in the peer range.

The README SHALL NOT claim the endpoint refuses everything S3 refuses; it
refuses the checks listed. Its examples SHALL compare downloaded bytes as
`new Uint8Array(await res.arrayBuffer())` against the uploaded `Uint8Array`
(not `bytes.buffer`, which is wrong for a pooled `Buffer`).

`docs/api-surface.md` (S3 section) SHALL document `serveS3`, `ServeS3Options`,
`S3Endpoint`, `S3ObjectCreatedEvent`. `docs/architecture.md` SHALL list the
new `packages/s3/src` files. `packages/s3/package.json` SHALL be at `2.2.0` and
`packages/s3/CHANGELOG.md` SHALL start with a hand-written `## 2.2.0` entry
(Added: `serveS3` and types, `transformToWebStream`; Changed: read-once
`Body`, with the error messages; peer floor `^2.1.0`).
`packages/core/package.json` SHALL be at `2.1.0`. No `dependencies` block and
no new `peerDependencies` entry SHALL appear in `packages/s3/package.json`.

#### Scenario: manifests
- **WHEN** `packages/s3/package.json` and `packages/core/package.json` are read
- **THEN** s3 is `2.2.0` with no `dependencies` and exactly the peers
  `@hochgi/test-kit` (`^2.1.0`), `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`
  (optional), and core is `2.1.0`

## MODIFIED Requirements

### Requirement: In-memory GetObject Body matches the SDK's Node Body
(added to `docs/internal/spec/s3-backing.md`; the file today covers list
only, and its title becomes "S3 in-memory backing")

The `Body` of a `GetObject` result from the in-memory backing SHALL be a Node
`Readable` over the stored bytes with three helpers sharing one
"transformed" flag, as the SDK's `sdkStreamMixin` (Node) has:

- `transformToByteArray(): Promise<Uint8Array>`;
- `transformToString(encoding?: string): Promise<string>` (default UTF-8; an
  encoding `Buffer` knows decodes with `Buffer`, any other label with
  `TextDecoder`, as the SDK does);
- `transformToWebStream(): ReadableStream<Uint8Array>` over the stored bytes.

After any one of them is called, every later call to any of the three SHALL
throw (or, for the two async helpers, reject with) an `Error` whose message is
`The stream has already been transformed.` `transformToWebStream()` SHALL
throw `The stream has been consumed by other callbacks.` when the `Readable`
is already flowing (piped, resumed, or has a `data` listener). Each
`GetObject` SHALL return a fresh `Body`.

This replaces the backing's earlier repeatable helpers. A semver note: it is
a fix (it matches real S3 + SDK), shipped in a minor with a CHANGELOG entry.

#### Scenario: transformToWebStream yields the stored bytes
- **WHEN** an object is put in-process and its `GetObject` `Body.transformToWebStream()` is read to the end
- **THEN** the concatenated chunks equal the stored bytes

#### Scenario: a second transform throws
- **WHEN** for each ordered pair of the three helpers, the first is called and then the second
- **THEN** the second throws or rejects with `The stream has already been transformed.`

#### Scenario: web stream after the Readable started flowing
- **WHEN** `Body.resume()` (or `pipe`) is called and then `Body.transformToWebStream()`
- **THEN** it throws `The stream has been consumed by other callbacks.`

#### Scenario: Buffer and TextDecoder encodings
- **WHEN** one `Body.transformToString('base64')` and another `Body.transformToString('windows-1252')` are read for an object storing `stored`
- **THEN** they return `c3RvcmVk` and `stored`

#### Scenario: each GetObject has its own Body
- **WHEN** a key is fetched twice and each `Body.transformToString()` is called once
- **THEN** both return the stored text

### Requirement: Rig lifecycle behaviour
(in `docs/internal/spec/core-public-api.md`; only the first bullet changes)

- `attach(x)` SHALL accept either a probed adapter (`ProbedAdapter`) or a
  lifecycle-only resource (`ProbedResource`: `reset()` + `close()`, with no
  `adapter` or `probe`), or a promise of either, and return what it was given
  (or a promise resolving to it). Its signatures are:

  ```ts
  attach<T extends ProbedAdapter<unknown, unknown> | ProbedResource>(adapter: T): T;
  attach<T extends ProbedAdapter<unknown, unknown> | ProbedResource>(adapter: Promise<T>): Promise<T>;
  ```

  A resource is reset and closed exactly like an adapter (registration order
  for `reset`, reverse for `close`); it has no probe to reset. Every other
  bullet is unchanged.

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

### Requirement: Core is a peer dependency of every sibling that needs it
(in `docs/internal/spec/core-public-api.md`; only the range sentence and the
first scenario change)

Every package under `packages/` that requires `@hochgi/test-kit` SHALL
declare it in `peerDependencies`, floored at the lowest minor whose surface
the package or its documented usage needs, and SHALL NOT declare it in
`dependencies`. Today that is `^2.1.0` for `s3` (its README attaches
`serveS3`, which needs 2.1's `attach`) and `^2.0.0` for the other 11. The rest
of the requirement is unchanged.

#### Scenario: core is a peer, never a direct dependency
- **WHEN** each `packages/*/package.json` is parsed
- **THEN** no `dependencies` map contains `@hochgi/test-kit`, `packages/s3`
  has `peerDependencies["@hochgi/test-kit"]` equal to `^2.1.0`, and each of
  the other 11 consuming packages has it equal to `^2.0.0`

## REMOVED Requirements

n/a. (The backing's repeatable `transformToString` / `transformToByteArray`
were behaviour, not a spec requirement; they are replaced under "In-memory
GetObject Body matches the SDK's Node Body".)

## Flow

```mermaid
sequenceDiagram
    participant C as HTTP caller (SUT or test)
    participant E as serveS3 endpoint
    participant K as Clock (harness.clock or option)
    participant A as s3.adapter.send
    participant P as s3.probe (rules, waiters)
    participant B as in-memory backing
    C->>E: GET / HEAD / PUT /bucket/key?X-Amz-...
    E->>E: checks 1-6: auth params#59; access key#59; signature#59; unsigned x-amz headers
    E->>K: now()
    E->>E: checks 7-15: expiry#59; method#59; path#59; bucket#59; chunked / no length#59; body length#59; digests
    alt a check fails
        E-->>C: S3 XML error (not recorded on the probe)
    else all pass
        E->>A: PutObject / GetObject / HeadObject command
        A->>P: record the call
        alt forward (default rule, forward(), drainAndForward())
            P->>B: dispatch
            B-->>E: result or S3-shaped error
        else answer / reject
            P-->>E: test value or test error
        else parked or captured
            P-->>E: waits for the test to settle it
        end
        opt PUT answered 2xx
            E->>E: onObjectCreated(event) (not awaited)
        end
        E-->>C: status, headers, body (or S3 XML error from the settlement)
    end
```

## Decisions (rung recorded)

| Decision | Outcome | Rung |
| --- | --- | --- |
| Opt-in | Only `serveS3` listens; adapter unchanged | Issue + user's pre-run check (1) |
| Attach | Widen core `attach` to `ProbedAdapter \| ProbedResource`; no new core type; endpoint is a `ProbedResource` with a no-op `reset` | User decision (B). `ProbedResource` reuse + no-op `reset` follow `presigner/factory.ts`. Compile-compat of 2.0-style `Rig` implementations checked with `tsc` before writing |
| Core peer floor for s3 | `^2.1.0`; others stay `^2.0.0` | User decision (B); floor rule follows the sibling-range precedent in `core-public-api.md` (`pglite-driver ^2.1.0`) |
| Body read-once | Shared flag, SDK error texts, fresh Body per GetObject | User decision (A); behaviour read from installed `@smithy/util-stream` `sdk-stream-mixin.js` and run locally |
| Checksums in query + header | Every supplied checksum must match; no precedence; ignore `x-amz-sdk-checksum-algorithm` | User decision (C). AWS docs (object-integrity pages) declare no precedence; checking all is at least as strict as any rule S3 could use |
| Unsigned `x-amz-*` headers | Refused, 403 `AccessDenied` | Issue intent ("refuses what S3 refuses"); real S3 behaviour (`There were headers present in the request which were not signed`). Added during spec; flagged in handoff |
| Header auth, anonymous, bucket-level paths, other methods | 501 / 403 / 501 / 405 | Issue out-of-scope list; codes are S3's for unimplemented, anonymous and unsupported-method requests |
| Bucket other than `s3.bucket` | 404 `NoSuchBucket` | Agreed default |
| Check order | auth params → key → signature → unsigned headers → expiry → method → path → bucket → transfer-encoding → content-length → body length → Content-MD5 form → digests | Issue table order; a tampered `X-Amz-Expires` is a signature failure, not an expiry |
| Refused requests | Not recorded on the probe | The probe models S3 operations; refused requests never become one (issue: "requests go through `s3.adapter.send`") |
| Error mapping from settlements | `$metadata.httpStatusCode` / `name` / `message`; 500 `InternalError` default; 304 no body | Agreed default; backing errors already carry these (`in-memory-backing.ts`) |
| Conditional headers | `If-Match` / `If-None-Match` passed through on PUT, GET, HEAD | Source: the backing already honours them on all three |
| No stored Content-Type | `binary/octet-stream` on the HTTP response only (backing unchanged) | Real S3 default for object `Content-Type` |
| `onObjectCreated` timing and errors | Before the response, not awaited; errors to `console.error` | Agreed default (fires on any 2xx PUT); `console.error` follows `rig.close()` in `core/src/rig.ts` |
| Event fields | Issue's fields + `eventVersion`, `eventSource`, `awsRegion`, `s3SchemaVersion`, `bucket.arn` | Issue (shape of an S3 `ObjectCreated:Put` record); no `sequencer` (format not needed by any acceptance item) |
| Future-dated `X-Amz-Date` | Not refused | Not in the issue; recorded out of scope |
| Checksum code | Pure CRC32 / CRC32C / CRC64NVME; `node:crypto` for SHA | Agreed default; issue forbids new runtime deps; `zlib.crc32` is Node ≥ 22.2 while `engines` is `>=22` |
| Bind address | `127.0.0.1` only | Issue ("no network beyond loopback") |
| Vitest fake timers | Feasible with default `vi.useFakeTimers()` | Checked before writing: an `http` server + `fetch` + `getSignedUrl` work under it in this repo's Vitest 3.2 |
| `IncompleteBody` | Answered from the server's `clientError` path | Checked before writing: Node 24 can still write a 400 after a mid-body half-close |
| Core CHANGELOG | none created | `packages/core` has no CHANGELOG today; GH-19 precedent left missing history out of scope |
| Chunked PUT / no `Content-Length` (checks 11–12) | 501 `NotImplemented` / 411 `MissingContentLength` | Phase 4 finding; issue intent ("refuses what S3 refuses"); S3's codes for a `Transfer-Encoding` upload and a missing length. Node's streaming `fetch` upload is the SUT bug this catches |
| `Content-MD5` (checks 14–15) | Checked with the `x-amz-checksum-*` values; malformed → 400 `InvalidDigest` | Phase 4 finding; issue intent; S3's codes. Same code path as check 15 |
| Credential scope service / date, real `X-Amz-Date`, repeated SigV4 params (check 3) | 400 `AuthorizationQueryParametersError` | Phase 4 finding (an impossible date never expired; a repeated `X-Amz-Signature` was accepted); issue intent |
| Status from a rejection outside 300–599 | 500, name kept | Phase 4 finding: `writeHead` threw, leaving an unhandled rejection and a hung request. Robustness; no S3 analogue |
| Internal failures, unparsable requests | 500 `InternalError`; Node's default 400 / 431 for parse errors | Phase 4 findings (`<Code>TypeError</Code>`; socket hang-up on oversized headers) |
| Event key encoding | Form-urlencoding per segment, `/` kept | Phase 4 finding; AWS event docs say the key is URL-encoded as `application/x-www-form-urlencoded` (`red flower.jpg` → `red+flower.jpg`). `/` kept matches the event examples AWS publishes. Both decode the same with `unquote_plus` / `decodeURIComponent` after `+`→space |
| Check-table row 1 wording | States the passing condition ("no `Authorization` header") like the other rows | Phase 4 finding (A3) |

Doc/code discrepancies noted: the issue's example `rig.clock.advance({ seconds: 301 })`
does not type-check (`Duration` is branded); the README uses `seconds(301)`. The
s3 README says the backing's `Body` helpers work "just like the real SDK";
before this change they were repeatable, which the SDK's are not.

## Out of scope (deferred)

| Item | Consequence of deferring |
| --- | --- |
| Virtual-hosted-style requests | Signing clients must use `forcePathStyle: true` |
| Header (non-presigned) SigV4 auth | 501; use `s3.adapter` in-process |
| Multipart upload, POST policies, versioning, `Range` | `Range` is ignored (full body, 200); the rest 405 / 501 / not modelled |
| CORS | Browser tests cannot use the endpoint yet |
| Refusing a future `X-Amz-Date`, or `X-Amz-Expires` > 604800 | Such URLs are accepted (the SDK will not mint the latter) |
| Storing checksums and returning `x-amz-checksum-*` on GET (`x-amz-checksum-mode`) | GET responses carry no checksum headers |
| SSE, ACL, tagging, storage-class headers on PUT | Accepted when signed; not modelled |
| `transformToString` / `transformToByteArray` after the `Readable` was piped | Not refused (the SDK's behaviour there is to hang) |
| Binding a non-loopback interface | Only `127.0.0.1` |
| Core CHANGELOG | Core's 2.1.0 is described in the PR and the s3 CHANGELOG only |
| Validating the credential-scope region (an optional `region` option) | Any region is accepted; a SUT signing for the wrong region passes |
| Validating `X-Amz-Security-Token` | Any token value is accepted (it is still covered by the signature) |
| Core closing a resource whose `attach(promise)` resolves after `rig.close()` | A `serveS3` passed to a closed (or closing) rig keeps listening, and `attach` throws or rejects so the caller never gets the endpoint to close; existing core behaviour, now with an OS handle |
| `400 InvalidURI` for a malformed percent-escape in the path (`%ZZ`) | Answers `500 InternalError` instead |
| Node's 408 / 413 parse-error answers | Request timeouts and chunk-extension overflows answer `400` |

## Acceptance mapping

1. `process.getActiveResourcesInfo()` `TCPServerWrap` counts, and `endpoint.url`
   (`packages/s3/test/integration/serve-s3-lifecycle.test.ts`).
2. HTTP status, headers and body of `fetch` against `endpoint.url` for every
   SDK-minted URL scenario, every check-table row (fail + pass), overrides,
   conditional requests (`packages/s3/test/integration/serve-s3.test.ts`, and
   siblings if a file grows past budget).
3. The raw `node:net` response for `IncompleteBody` (same area).
4. Expiry statuses under `manualClock()`, Vitest fake timers, and an explicit
   `clock` option (`packages/s3/test/integration/serve-s3-clock.test.ts`).
5. `s3.probe.calls` entries, and fetch settlement relative to park /
   intercept / `drainAndForward()` / `pending.forward()` (serve-s3 probe tests).
6. `onObjectCreated` spy calls, argument, and `console.error` spy.
7. `GetObject` `Body` helpers in-process
   (`packages/s3/test/integration/body-helpers.test.ts`).
8. Core `attach` runtime (reset / close spies) and type-level checks
   (`@ts-expect-error`, a 2.0-style `Rig` assignment) in `packages/core/test`.
9. `packages/core/test/unit/package-graph.test.ts`: s3 at `^2.1.0`, the 11 others at `^2.0.0`.
10. Manifests, README section, `docs/api-surface.md`, `docs/architecture.md`,
    CHANGELOG first heading (phase 4 review; the manifest scenario may be a test).

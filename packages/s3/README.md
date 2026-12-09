# @hochgi/test-kit-s3

S3 client and presigner adapters for component tests, with an
in-memory backing — no disk, no network, no module-global state. The
backing dispatches on `command.constructor.name` (a string) so the
adapter is robust to having multiple `@aws-sdk/client-s3` copies in the
same test process.

For code that hands presigned URLs to its callers, an opt-in loopback
endpoint, `serveS3`, serves those URLs over HTTP on top of the same
probed adapter. See
[Serving presigned URLs over HTTP](#serving-presigned-urls-over-http).

## Why two seams?

S3 consumers in production touch two independent SDK surfaces:

- **`S3Client`** from `@aws-sdk/client-s3` — handles real requests
  (`PutObject`, `GetObject`, …).
- **`getSignedUrl`** from `@aws-sdk/s3-request-presigner` — a standalone
  module-level function that constructs a pre-signed URL. It is **not**
  routed through `S3Client.send`, so no `S3Client` mock can intercept
  it.

This package exposes two adapters — `createProbedS3Adapter` and
`createProbedPresignerAdapter` — each with its own probe. Production
wires the real SDK; tests wire the probes via DI.

## Install

```bash
npm install --save-dev @hochgi/test-kit @hochgi/test-kit-s3
```

Peer dependencies (consumer must provide): `@hochgi/test-kit` (`^2.1.0`:
`rig.attach(serveS3(...))` needs 2.1's `attach`) and `@aws-sdk/client-s3`.
`@aws-sdk/s3-request-presigner` is an **optional** peer, marked
`peerDependenciesMeta.optional` so npm won't auto-install or warn about it.
It is loaded lazily (dynamic `import()`) only when a presign call is
**forwarded** to the real `getSignedUrl`. Importing this package, creating
either adapter, and settling presign calls with `answer` / `answerWith` /
`reject` never need it. A forward without it installed rejects the probed
call with a plain `Error` naming `@aws-sdk/s3-request-presigner` and the
command, whose `cause` is the original import error.

## Quick start

```typescript
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { createRig } from "@hochgi/test-kit";
import {
    createProbedS3Adapter,
    createProbedPresignerAdapter,
} from "@hochgi/test-kit-s3";

const rig = createRig();
const s3 = rig.attach(
    createProbedS3Adapter({ harness: rig, bucket: "my-bucket" }),
);
const presigner = rig.attach(
    createProbedPresignerAdapter({ harness: rig }),
);

// Default rule for s3.adapter is forward — commands hit the in-memory backing.
await s3.adapter.send(
    new PutObjectCommand({ Bucket: "my-bucket", Key: "a", Body: "hello" }),
);
const get = await s3.adapter.send(
    new GetObjectCommand({ Bucket: "my-bucket", Key: "a" }),
);
expect(await get.Body!.transformToString()).toBe("hello");

// Calls park with no default rule — programming an answer is mandatory.
presigner.probe.always().answerWith((call) => {
    const { commandInput, options } = call;
    const { Bucket, Key } = commandInput as { Bucket: string; Key: string };
    return `https://fake/${Bucket}/${Key}?expires=${options?.expiresIn ?? 0}`;
});

const url = await presigner.adapter.signUrl(
    s3.adapter,
    new GetObjectCommand({ Bucket: "my-bucket", Key: "a" }),
    { expiresIn: 3600 },
);
expect(url).toBe("https://fake/my-bucket/a?expires=3600");

await rig.close();
```

## What each adapter returns

```typescript
const { adapter, probe, reset, close } =
    createProbedS3Adapter({ harness: rig, bucket });

const { adapter, probe, close } =
    createProbedPresignerAdapter({ harness: rig });
```

- `s3.adapter: S3Client` — `.send(command)` returns a Promise that the
  probe routes through.
- `presigner.adapter: { signUrl }` — drop-in replacement for
  `getSignedUrl`.
- `probe` — `.calls`, `.command(CommandClass)`, `.command(name)`,
  `.expect.*`, `.drain()`, `.drainAndReject(error)`,
  `.drainAndForward()`. Both probes are forwardable
  (`ForwardableProbe` / `ForwardableSelection` /
  `ForwardablePendingCall` from `@hochgi/test-kit`).
- `reset()` (S3 only) — clears the in-memory store; useful between
  tests.
- `close()` — disposes; `rig.close()` runs it automatically.

## Three verbs: `forward` / `answer` / `reject`

Every intercepted call can be settled three ways:

- **`forward`** — run the real thing behind the seam: the S3 adapter's
  in-memory backing, or for the presigner the real `getSignedUrl`.
  - `createProbedS3Adapter` supports `PutObject`, `GetObject`,
    `HeadObject`, `DeleteObject`, `DeleteObjects`, `ListObjects`,
    `ListObjectsV2`, `CopyObject`, `GetObjectTagging`,
    `PutObjectTagging`, `CreateBucket`, `DeleteBucket`. Any other
    command throws a plain `Error` from `errors.unsupportedForward`;
    tests must program an explicit `answer` or `reject`. This is by
    design — no silent partial fakes.
  - `ListObjects`/`ListObjectsV2` honor real pagination: `MaxKeys`
    (default **and hard cap** 1000 — values above 1000 are silently
    clamped, matching real S3), `ContinuationToken` /
    `NextContinuationToken` (v2) and `Marker` / `NextMarker` (v1),
    `StartAfter` (v2, fallback when no `ContinuationToken`),
    `IsTruncated`, prefix filtering, `Delimiter` / `CommonPrefixes`
    rollup, and stable UTF-8 byte lexicographic key order across pages
    (matching S3's sort, not JavaScript's UTF-16).
  - `createProbedPresignerAdapter` has no default rule — calls park
    until the test settles them. Forwarding is opt-in: see
    [Forwarding presign calls](#forwarding-presign-calls).
- **`answerWith((call) => out)`** / **`answer(out)`** — resolve with a
  caller-provided value.
- **`reject(error)`** — fail the call.

## Programming calls

```typescript
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

// Reject every Get; default-forward stays for everything else.
s3.probe.command(GetObjectCommand).always().reject(new Error("s3 outage"));

// One-shot: the next Put is rejected, then forwarding resumes.
s3.probe.command(PutObjectCommand).once().reject(new Error("transient"));

// Plumbing: capture and forward manually.
const promise = s3.adapter.send(new GetObjectCommand({ Bucket: "b", Key: "k" }));
const next = await s3.probe.command(GetObjectCommand).expect.intercept();
expect(next.input).toMatchObject({ Bucket: "b", Key: "k" });
next.forward();
await promise;
```

## Forwarding presign calls

`always().forward()`, `once().forward()` (on the probe or a selection
such as `probe.command(PutObjectCommand)`), `pending.forward()` and
`probe.drainAndForward()` settle a presign call by calling the real
`getSignedUrl` from `@aws-sdk/s3-request-presigner` with the recorded
client, the original command instance and the options object, verbatim.
The probed call resolves with the URL the SDK returns, or rejects with
the SDK's own error. The kit adds no header or option logic: signing and
header hoisting are exactly what the SDK decides.

Pass a **real SDK `S3Client` with explicit credentials**. SigV4
presigning is then offline crypto — no network call:

```typescript
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { parsePresignedUrl } from "@hochgi/test-kit-s3";

const signingClient = new S3Client({
    region: "us-east-1",
    credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
});

presigner.probe.always().forward();
const url = await presigner.adapter.signUrl(
    signingClient,
    new PutObjectCommand({ Bucket: "test-bucket", Key: "tenants/42/x.pdf" }),
    { expiresIn: 900 },
);

const parsed = parsePresignedUrl(url);
expect(parsed.key).toBe("tenants/42/x.pdf");
expect(parsed.expiresIn).toBe(900);
expect(parsed.credential.accessKeyId).toBe("AKIDEXAMPLE");
```

Passing the probed S3 adapter's client (`s3.adapter`) to a **forwarded**
presign call is not supported. It has no credentials, so the SDK would
run the default credential chain (env vars, `~/.aws`, IMDS), which is
non-deterministic and can reach the network. It is fine for presign calls
the test answers or rejects.

**Hoisting.** By default the SDK moves `x-amz-*` headers (for example
`ChecksumCRC64NVME` → `x-amz-checksum-crc64nvme`) into the query string,
where they are signed but not listed in `X-Amz-SignedHeaders`. A caller
that needs one sent as a header passes it in
`unhoistableHeaders: new Set(["x-amz-checksum-crc64nvme"])`.
`content-type` is signed only when listed in
`signableHeaders: new Set(["content-type"])`.

### `parsePresignedUrl`

`parsePresignedUrl(url: string | URL): ParsedPresignedUrl` is a pure,
dependency-free reader for assertions:

```typescript
interface ParsedPresignedUrl {
    readonly bucket: string;
    readonly key: string;
    readonly expiresIn: number;
    readonly signedHeaders: readonly string[];
    readonly credential: {
        readonly accessKeyId: string;
        readonly date: string; // yyyymmdd from the credential scope
        readonly region: string;
        readonly service: string;
    };
    readonly securityToken: string | undefined;
    readonly signingDate: string; // raw X-Amz-Date
    readonly hoisted: Readonly<Record<string, string>>;
}
```

- `bucket` / `key` — virtual-hosted when the host is `<bucket>.s3.…` or
  `<bucket>.s3-…`, otherwise path-style (custom endpoints such as
  `localhost:4566` or MinIO). Both are percent-decoded.
- `hoisted` — every `x-amz-*` query parameter except the seven SigV4
  ones (`X-Amz-Algorithm`, `-Credential`, `-Date`, `-Expires`,
  `-SignedHeaders`, `-Signature`, `-Security-Token`). The signature is
  not returned.
- Throws an `Error` naming the parameter when `X-Amz-Credential`,
  `X-Amz-Date`, `X-Amz-Expires` or `X-Amz-SignedHeaders` is missing
  (not a presigned S3 URL) or malformed.

## Serving presigned URLs over HTTP

Many services never move bytes through S3 themselves: they hand their
callers a presigned `PUT` (an upload link) or `GET` (a download URL), and
the caller talks to S3 directly over HTTP. `serveS3` is a loopback S3
endpoint for that caller's side. It listens on `127.0.0.1`, runs each
request through the checks below, and turns each one it admits into a
command on `s3.adapter`. Requests go through `s3.adapter.send(...)`, not
around the probe, so rules, `expect.*` and `calls` on `s3.probe` apply to
HTTP callers.

```typescript
import { createRig } from "@hochgi/test-kit";
import { createProbedS3Adapter, serveS3 } from "@hochgi/test-kit-s3";

const rig = createRig();
const s3 = rig.attach(createProbedS3Adapter({ harness: rig, bucket: "uploads" }));
const secretsById = new Map([["AKIDEXAMPLE", "secret"]]);
const endpoint = await rig.attach(
    serveS3({
        harness: rig,
        s3, // requests go through s3.adapter.send → probed
        credentials: (accessKeyId) => secretsById.get(accessKeyId), // undefined → 403 InvalidAccessKeyId
        // clock: defaults to harness.clock
        // port: defaults to 0 (a free port)
        onObjectCreated: (event) => {}, // optional; see below
    }),
);

endpoint.url; // e.g. http://127.0.0.1:53121, the endpoint a signing client targets
```

A signing client aims its URLs at the endpoint with
**`endpoint: endpoint.url` and `forcePathStyle: true`** (requests are
path-style, `/<bucket>/<key>`):

```typescript
import { S3Client } from "@aws-sdk/client-s3";

const signingClient = new S3Client({
    region: "us-east-1",
    credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
    endpoint: endpoint.url,
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED", // see "Checksums" below
});
```

A test of a service that receives presigned URLs from a dependency can
then run the whole flow against an endpoint that applies the checks below
(here the rig is on a fake clock; see the next section):

```typescript
import { seconds } from "@hochgi/test-kit";

const bytes = new TextEncoder().encode("%PDF-1.7"); // the upload, a Uint8Array

// The dependency's double mints links with a client aimed at endpoint.url.
const { url, headers } = await dependency.createUpload({ contentType: "application/pdf", size: bytes.length });

expect((await fetch(url, { method: "PUT", headers: { ...headers, "Content-Type": "text/plain" }, body: bytes })).status).toBe(403);
expect((await fetch(url, { method: "PUT", headers, body: bytes })).status).toBe(200);
expect((await fetch(url, { method: "PUT", headers, body: bytes })).status).toBe(412); // create-only

const download = await dependency.downloadUrl(key); // expires in 300 s
expect(new Uint8Array(await (await fetch(download)).arrayBuffer())).toEqual(bytes);
await rig.clock.advance(seconds(301));
expect((await fetch(download)).status).toBe(403); // expired on the virtual clock
```

### Signing time vs. the clock

`getSignedUrl` stamps `X-Amz-Date` from `Date.now()` unless it is given
`signingDate`, while the endpoint checks expiry against `clock.now()` (the
`clock` option, else `harness.clock`):

- Under a fake clock that also fakes `Date` (Vitest `vi.useFakeTimers()`
  or Jest fake timers, installed before `createRig()`), the SDK's
  `X-Amz-Date` agrees with the clock on its own.
- Otherwise pass `signingDate: new Date(rig.clock.now())`. With
  `manualClock()` this is **required**: it starts at 0 (1970-01-01), so a
  URL stamped with the wall clock would not expire until the manual clock
  reached the wall clock's date.

```typescript
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createRig, manualClock, seconds } from "@hochgi/test-kit";
import { createProbedS3Adapter, serveS3 } from "@hochgi/test-kit-s3";

const rig = createRig({ clock: manualClock() });
const s3 = rig.attach(createProbedS3Adapter({ harness: rig, bucket: "uploads" }));
const endpoint = await rig.attach(serveS3({ harness: rig, s3, credentials: () => "secret" }));
const signingClient = new S3Client({
    region: "us-east-1",
    credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
    endpoint: endpoint.url,
    forcePathStyle: true,
});
await s3.adapter.send(new PutObjectCommand({ Bucket: "uploads", Key: "a.pdf", Body: "%PDF" }));

const url = await getSignedUrl(signingClient, new GetObjectCommand({ Bucket: "uploads", Key: "a.pdf" }), {
    signingDate: new Date(rig.clock.now()),
    expiresIn: 300,
});
expect((await fetch(url)).status).toBe(200);
await rig.clock.advance(seconds(300));
expect((await fetch(url)).status).toBe(200); // clock.now() = X-Amz-Date + 300 s: still valid
await rig.clock.advance(seconds(1));
expect((await fetch(url)).status).toBe(403); // AccessDenied: "Request has expired"
```

A URL whose `X-Amz-Date` is later than `clock.now()` is not refused for
that.

### Checksums

An `S3Client` from an SDK version whose `requestChecksumCalculation`
defaults to `"WHEN_SUPPORTED"` (or any client set to it) puts
`x-amz-checksum-crc32=AAAAAA==`, the CRC32 of an empty body, in every
presigned PUT URL: it signs before there is a body. Not every version in
the `@aws-sdk/client-s3` peer range does this; older ones have no such
default. Real S3 refuses such a URL for a non-empty body with
`400 BadDigest`, and so does `serveS3`. Sign with
`requestChecksumCalculation: "WHEN_REQUIRED"`, or supply the real checksum
(for example `ChecksumSHA256`, hoisted into the query by default, or kept
as a signed header with `unhoistableHeaders`).

`Content-MD5`, when sent, must be the base64 of 16 bytes
(`400 InvalidDigest` otherwise). It and every `x-amz-checksum-crc64nvme`,
`-crc32`, `-crc32c`, `-sha256` and `-sha1` value a PUT supplies, as a
header or a query parameter, must match the body; none takes precedence.
`x-amz-sdk-checksum-algorithm` and `x-amz-checksum-mode` are not checksums
and are ignored.

### What the endpoint checks

Each request is checked in this order, and the first failure answers with
S3's status and error code. A refused request never reaches
`s3.adapter.send`, so it is not recorded on `s3.probe`.

| # | Check | On failure |
| --- | --- | --- |
| 1 | The request has no `Authorization` header (header SigV4 auth is not served) | 501 `NotImplemented` |
| 2 | The query has `X-Amz-Algorithm` or `X-Amz-Signature` (else anonymous) | 403 `AccessDenied` |
| 3 | `X-Amz-Algorithm` is `AWS4-HMAC-SHA256`; `X-Amz-Credential` has five `/` parts, its service part is `s3` and its date part is the `X-Amz-Date` day; `X-Amz-Date` is `YYYYMMDDTHHMMSSZ` and a real UTC instant (no month 13, no second 60); `X-Amz-Expires` is a non-negative integer; `X-Amz-SignedHeaders` and `X-Amz-Signature` are present; none of the seven SigV4 parameters appears twice (in any letter case) | 400 `AuthorizationQueryParametersError` |
| 4 | `credentials(accessKeyId)` returns a secret | 403 `InvalidAccessKeyId` |
| 5 | The SigV4 query signature, re-derived from the method, the raw path, the query without `X-Amz-Signature`, the headers named in `X-Amz-SignedHeaders` and `UNSIGNED-PAYLOAD`, equals `X-Amz-Signature` (a tampered key or `X-Amz-Expires`, a wrong secret, method or signed header value) | 403 `SignatureDoesNotMatch` |
| 6 | Every `x-amz-*` request header is listed in `X-Amz-SignedHeaders` | 403 `AccessDenied` (`There were headers present in the request which were not signed`) |
| 7 | `clock.now()` ≤ `X-Amz-Date` + `X-Amz-Expires` seconds, on the injected clock | 403 `AccessDenied` (`Request has expired`) |
| 8 | The method is `GET`, `HEAD` or `PUT` | 405 `MethodNotAllowed` |
| 9 | The path has a non-empty key after the bucket (bucket-level operations are not served) | 501 `NotImplemented` |
| 10 | The bucket is `s3.bucket` | 404 `NoSuchBucket` |
| 11 | PUT: no `Transfer-Encoding` header (chunked uploads, such as a `fetch` with a stream body, are not served) | 501 `NotImplemented` (`A header you provided implies functionality that is not implemented`) |
| 12 | PUT: a `Content-Length` header | 411 `MissingContentLength` |
| 13 | PUT: the body has as many bytes as `Content-Length` | 400 `IncompleteBody` |
| 14 | PUT: a `Content-MD5` header, if sent, is the base64 of 16 bytes | 400 `InvalidDigest` |
| 15 | PUT: `Content-MD5` and every supplied checksum match the body (see above) | 400 `BadDigest` |

Errors have `Content-Type: application/xml` and S3's XML error body
(`<Error><Code>…</Code><Message>…</Message></Error>`), with the `<Code>`
and `<Message>` text XML-escaped. An error to a HEAD, and a `304`, carry
the status only.

A request Node's HTTP parser cannot read (other than the short body of a
PUT, check 13: a GET whose body is cut short or malformed is not check 13)
answers `431` for oversized headers and `400` for any other parse error,
unlike Node's default, which answers `408` for a request timeout and `413`
for a chunk-extension overflow. Either answer has `Connection: close`, and
the socket is closed.

A failure inside the endpoint that is not the call's settlement (for
example a throwing `credentials` callback, or a `response-*` value that is
not a valid header value) answers `500` `InternalError` with the failure's
message, or destroys the socket if the response has already started.

### Requests are commands on `s3.adapter`

| Method | Command | Input |
| --- | --- | --- |
| PUT | `PutObjectCommand` | `Bucket`, `Key`, `Body` (the bytes), `ContentLength`; when sent, `ContentType` (the `Content-Type` header), `Metadata` (`x-amz-meta-*` headers and query parameters), `IfMatch`, `IfNoneMatch` |
| GET | `GetObjectCommand` | `Bucket`, `Key`; when sent, `IfMatch`, `IfNoneMatch`, and a `Response*` field per `response-*` query parameter |
| HEAD | `HeadObjectCommand` | as GET |

The HTTP response follows the call's settlement:

- **Resolved.** PUT answers `200` with an empty body and `ETag` (the
  result's `ETag`, or the quoted MD5 of the body when it has none). GET
  answers `200` with the result's `Body` bytes, `Content-Type` (the stored
  one, `binary/octet-stream` when none), `Content-Length`, `ETag`,
  `Last-Modified` and one `x-amz-meta-<name>` header per metadata entry.
  HEAD answers GET's headers without a body (`Content-Length` from the
  result's `ContentLength`, `0` when it has none). `response-content-type`,
  `response-content-disposition`, `response-content-language`,
  `response-content-encoding`, `response-cache-control` and
  `response-expires` set the matching header. A `Body` answered by a rule
  may be a `Uint8Array`, a string, an object with `transformToByteArray()`
  or `transformToString()`, a Node `Readable`, a web `ReadableStream`, or
  `undefined` (empty); any other `Body` (such as an object-mode `Readable`
  of numbers) answers `500` `InternalError`.
- **Rejected.** The status is the error's `$metadata.httpStatusCode` when
  it is an integer from 300 to 599 (500 otherwise, including when absent),
  `<Code>` its `name` (`InternalError` when absent, empty or `Error`),
  `<Message>` its `message`. The backing's errors already carry
  these: a missing key is `404 NoSuchKey`, a create-only PUT on an
  existing key `412 PreconditionFailed`, a matching `If-None-Match` GET
  `304`.
- **Pending** (parked, or captured and not yet settled). The HTTP response
  waits for the test to settle the call.

```typescript
import { GetObjectCommand, PutObjectCommand, S3ServiceException } from "@aws-sdk/client-s3";

// The next HTTP PUT answers 503 <Code>SlowDown</Code>; the one after is forwarded.
s3.probe.command(PutObjectCommand).once().reject(
    new S3ServiceException({
        name: "SlowDown",
        $fault: "server",
        $metadata: { httpStatusCode: 503 },
        message: "Reduce your request rate.",
    }),
);

// Hold a download until the test lets it through.
s3.probe.command(GetObjectCommand).once().park();
// ... the caller's GET is now in flight and unanswered ...
s3.probe.drainAndForward();
```

### `onObjectCreated`

When given, `onObjectCreated(event)` is called once for each PUT that
answers `200` (including one a probe rule answered) and never for any
other request. It is called before the response is sent and is not
awaited; a throw or a rejection goes to `console.error` and does not
change the response. The event has the shape of an S3 `ObjectCreated:Put`
record, so a test can feed it to whatever reacts to uploads in
production (for example an SQS consumer, as `{ Records: [event] }`):

```typescript
interface S3ObjectCreatedEvent {
    readonly eventVersion: "2.1";
    readonly eventSource: "aws:s3";
    readonly awsRegion: string; // the region of the URL's credential scope
    readonly eventTime: string; // new Date(clock.now()).toISOString()
    readonly eventName: "ObjectCreated:Put";
    readonly s3: {
        readonly s3SchemaVersion: "1.0";
        readonly bucket: { readonly name: string; readonly arn: string }; // arn:aws:s3:::<name>
        readonly object: {
            readonly key: string; // each "/"-separated segment form-urlencoded, "/" kept (see below)
            readonly size: number; // body bytes
            readonly eTag: string; // the response ETag without quotes
        };
    };
}
```

`s3.object.key` encodes each `/`-separated segment of the key as
`application/x-www-form-urlencoded`, as `URLSearchParams` serializes it
(space as `+`; ASCII letters, digits and `*-._` kept; every other UTF-8
byte percent-encoded), and joins them with `/`: `photos/photo (1).jpg` is
`photos/photo+%281%29.jpg`.

### Lifecycle and opt-in

- **Opt-in.** Nothing listens unless a test calls `serveS3`. Importing
  this package, creating either adapter and using them in-process start
  no server. The endpoint binds `127.0.0.1` only.
- `serveS3` resolves once the server listens, and rejects with the listen
  error when it cannot (`EADDRINUSE` when `port` is taken). It does not
  attach itself: `await rig.attach(serveS3({ ... }))`, as for every factory.
- `endpoint.close()` stops listening and destroys every open socket,
  including one whose request waits on a parked call (that call stays
  parked). A second `close()` resolves. `rig.close()` closes an attached
  endpoint.
- `endpoint.reset()` changes nothing: the S3 adapter owns the store, and
  `rig.reset()` resets it.

### Out of scope

- Virtual-hosted-style requests (`<bucket>.localhost`): path-style only, so
  sign with `forcePathStyle: true`.
- Header (non-presigned) SigV4 auth: `501`; use `s3.adapter` in-process.
- Multipart upload, POST policies (browser form uploads), versioning and
  `Range` (ignored: a ranged GET answers the full body with `200`).
- CORS, so browser tests cannot use the endpoint yet.
- Refusing a future `X-Amz-Date`, or an `X-Amz-Expires` above 604800 (the
  SDK will not mint one): such URLs are accepted.
- Stored checksums: GET responses carry no `x-amz-checksum-*` headers.
- SSE, ACL, tagging and storage-class headers on PUT: accepted when
  signed, not modelled.
- Interfaces other than loopback.
- Accepted without being validated:
  - the credential-scope region: any region is accepted, so a service
    that signs for the wrong region still passes;
  - `X-Amz-Security-Token`: any value is accepted (it is still covered by
    the signature).
- `transformToString()` / `transformToByteArray()` on a `GetObject` `Body`
  whose `Readable` was already piped: not refused (the SDK hangs there).
- Closing an endpoint the rig refuses, on `@hochgi/test-kit` 2.1.0: from
  2.1.1, `rig.attach` closes an endpoint it refuses. That is one passed to
  a closed or closing rig (`attach` throws), and one attached earlier that
  resolves after `rig.close()` has started (`attach` rejects once it is
  closed). On core 2.1.0 such an endpoint keeps listening, so start
  endpoints while the rig is open.
- `400 InvalidURI` for a malformed percent-escape in the path (`%ZZ`): such
  a request answers `500` `InternalError`.
- Node's `408` / `413` parse-error answers: a request timeout or a
  chunk-extension overflow answers `400`.

## Recorded shape

S3 client calls are recorded as `{ commandName, command, input }`:

- `commandName: string` — `command.constructor.name` (e.g.
  `"PutObjectCommand"`). Used by `command(...)`.
- `command` — the original command instance.
- `input` — the command's `input` property.

Presigner calls are recorded as `{ commandName, commandInput, options, client }`
at the top level (no nested `input` field). `PresignPendingCall` exposes
the same fields:

- `commandName: string` — the command constructor name.
- `commandInput` — the command's input.
- `options` — presign options (`expiresIn`, etc.).
- `client: S3Client` — the exact client passed as the first argument of
  `signUrl` (identity, not a copy).

Querying:

```typescript
s3.probe.calls;                                  // ReadonlyArray
s3.probe.command(GetObjectCommand);              // constructor filter
s3.probe.command("GetObjectCommand");            // string filter (minified bundles)
```

## In-memory backing

Replaces the older `mock-aws-s3-v3` dependency. Highlights:

- Map-based store keyed by `${bucket}/${key}`.
- Dispatches on `command.constructor.name` (string), so the adapter
  works even when the consumer's `@aws-sdk/client-s3` version differs
  from any version this package may have installed transitively.
- Each `GetObject` returns a fresh `Body`: a Node `Readable` with the
  SDK's `transformToByteArray()`, `transformToString(encoding?)` (UTF-8 by
  default) and `transformToWebStream()`. As with the SDK, a `Body` can be
  transformed **once**: after any one helper, every later call to any of
  the three throws (the async ones reject) `The stream has already been
  transformed.`, and `transformToWebStream()` throws `The stream has been
  consumed by other callbacks.` once the `Readable` is flowing (piped,
  resumed, or given a `data` listener). Read the bytes once and keep them,
  or send another `GetObject`.
- **ETag** is the MD5 of the stored body, quoted
  (`"${md5(body)}"`) — real AWS semantics for non-multipart objects.
  Rewriting a key with different bytes yields a different ETag;
  identical bytes under different keys share an ETag. Tagging does not
  change the ETag. `CopyObject` reports the ETag of the copied body
  (equals the source for a plain copy).
- **Conditional requests** on `GetObject` / `HeadObject` / `PutObject`:
  - `IfMatch` — 412 `PreconditionFailed` when the current ETag differs
    (GET/HEAD/PUT compare-and-swap).
  - `IfNoneMatch` — 304 `NotModified` on GET/HEAD when it matches;
    `IfNoneMatch: '*'` on PUT is create-only (412 when the key exists).
  Errors use `S3ServiceException` with the canonical `.name` and
  `$metadata.httpStatusCode`, matching the `NoSuchKey` discrimination
  pattern (`err.name === '…'` works cross-SDK-copy).
- `NoSuchKey` is thrown using the SDK's own class for missing keys.
- `VersionId` / object versioning is **not** modelled — the store is
  last-write-wins per key.

## See also

- [`docs/api-surface.md`](../../docs/api-surface.md) — full reference.
- [`docs/concepts.md`](../../docs/concepts.md) — mental model.


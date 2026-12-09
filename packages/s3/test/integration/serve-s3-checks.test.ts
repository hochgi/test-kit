/**
 * Delta GH-33 (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md)
 * → "Requirement: The endpoint refuses what S3 refuses" (acceptance items 2
 *   and 3): every row of the check table, failing and passing, and the two
 *   paragraphs after it (requests Node cannot parse; failures inside the
 *   endpoint).
 *
 * Tampering edits the minted URL as a string, so every other byte of it stays
 * exactly as the SDK signed it.
 */
import { connect } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
    DeleteObjectCommand,
    GetObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    type ChecksumAlgorithm,
    type PutObjectCommandInput,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { manualClock, seconds } from '@hochgi/test-kit';
import {
    ACCESS_KEY_ID,
    BUCKET,
    CHECK_BYTES,
    CHECK_CRC32,
    CHECK_CRC32C,
    CHECK_CRC64NVME,
    HANG_BOUND_MS,
    OTHER_BYTES,
    SECRET_ACCESS_KEY,
    expectS3Error,
    expectStatus,
    md5Base64,
    put,
    request,
    sha1Base64,
    sha256Base64,
    signingClient,
    useServeS3,
    useUnhandledRejections,
    withServeS3,
    type HttpResult,
} from './serve-s3-fixture.js';

const serve = useServeS3();

/** Replaces exactly one occurrence of `from` in a minted URL. */
function tamper(url: string, from: string, to: string): string {
    expect(url, `minted URL contains ${from}`).toContain(from);
    return url.replace(from, to);
}

/** The header names a minted URL signs. */
function signedHeaders(url: string): readonly string[] {
    return new URL(url).searchParams.get('X-Amz-SignedHeaders')?.split(';') ?? [];
}

function storedObject(key: string): Promise<unknown> {
    return serve.current.s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: 'stored' }));
}

describe('checks 1–4: auth parameters and the access key', () => {
    it('header auth is not served', async () => {
        const { endpoint } = serve.current;
        const authorization =
            `AWS4-HMAC-SHA256 Credential=${ACCESS_KEY_ID}/20260101/us-east-1/s3/aws4_request, ` +
            'SignedHeaders=host, Signature=0000';
        const result = await request(`${endpoint.url}/${BUCKET}/k.txt`, { headers: { authorization } });
        expectS3Error(result, 501, 'NotImplemented');
    });

    it('an unsigned request is anonymous', async () => {
        const { endpoint } = serve.current;
        expectS3Error(await request(`${endpoint.url}/${BUCKET}/k.txt`), 403, 'AccessDenied');
    });

    it('a malformed SigV4 query', async () => {
        const { sign } = serve.current;
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));
        const credential = /X-Amz-Credential=[^&]*&?/.exec(url)?.[0] ?? 'X-Amz-Credential';
        expectS3Error(await request(tamper(url, credential, '')), 400, 'AuthorizationQueryParametersError');
    });

    it('an unknown access key', async () => {
        const { s3, secrets, sign } = serve.current;
        await s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: 'known.txt', Body: 'known' }));
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'known.txt' }));

        secrets.delete(ACCESS_KEY_ID);
        expectS3Error(await request(url), 403, 'InvalidAccessKeyId');

        secrets.set(ACCESS_KEY_ID, SECRET_ACCESS_KEY);
        expectStatus(await request(url), 200);
    });
});

/** The minted URL's `X-Amz-Date`, checked to be `YYYYMMDDTHHMMSSZ`. */
function amzDateOf(url: string): string {
    const amzDate = new URL(url).searchParams.get('X-Amz-Date') ?? '';
    expect(amzDate, 'minted X-Amz-Date').toMatch(/^\d{8}T\d{6}Z$/);
    return amzDate;
}

/** The minted (encoded) `X-Amz-Credential` up to and including its date part. */
function credentialThrough(day: string): string {
    return `X-Amz-Credential=${ACCESS_KEY_ID}%2F${day}%2F`;
}

/** The calendar day after `YYYYMMDD`, as `YYYYMMDD`. */
function nextDay(day: string): string {
    const [year, month, date] = [day.slice(0, 4), day.slice(4, 6), day.slice(6, 8)].map(Number);
    return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10).replaceAll('-', '');
}

describe('check 3: SigV4 parameters S3 rejects', () => {
    const signGet = (): Promise<string> => serve.current.sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));

    it('a credential scope for another service', async () => {
        const url = await signGet();
        const result = await request(tamper(url, '%2Fs3%2Faws4_request', '%2Fsts%2Faws4_request'));
        expectS3Error(result, 400, 'AuthorizationQueryParametersError');
    });

    it('a credential date that is not the X-Amz-Date day', async () => {
        const url = await signGet();
        const day = amzDateOf(url).slice(0, 8);
        const result = await request(tamper(url, credentialThrough(day), credentialThrough(nextDay(day))));
        expectS3Error(result, 400, 'AuthorizationQueryParametersError');
    });

    // The credential date is moved to the replaced date's day too, so only "a real UTC instant" can refuse it.
    // The last three are roll-over dates: `Date.parse` accepts them and lands on another instant.
    it.each(['20261301T000000Z', '20261209T235960Z', '20260230T000000Z', '20261209T240000Z', '20260431T120000Z'])(
        'an impossible X-Amz-Date: %s',
        async (amzDate) => {
            const url = await signGet();
            const minted = amzDateOf(url);
            const redated = tamper(url, `X-Amz-Date=${minted}`, `X-Amz-Date=${amzDate}`);
            const rescoped = tamper(
                redated,
                credentialThrough(minted.slice(0, 8)),
                credentialThrough(amzDate.slice(0, 8)),
            );
            expectS3Error(await request(rescoped), 400, 'AuthorizationQueryParametersError');
        },
    );

    // Requirement line (check 3): "X-Amz-Algorithm is AWS4-HMAC-SHA256; X-Amz-Credential has five / parts …;
    // X-Amz-Expires is an integer" (non-negative: a count of seconds).
    it.each([
        { change: 'another algorithm', from: 'X-Amz-Algorithm=AWS4-HMAC-SHA256', to: 'X-Amz-Algorithm=AWS4-HMAC-SHA1' },
        { change: 'no aws4_request part', from: '%2Fs3%2Faws4_request', to: '%2Fs3' },
        { change: 'a negative X-Amz-Expires', from: 'X-Amz-Expires=300', to: 'X-Amz-Expires=-1' },
        { change: 'a fractional X-Amz-Expires', from: 'X-Amz-Expires=300', to: 'X-Amz-Expires=1.5' },
    ])('a SigV4 parameter check 3 refuses: $change ($to)', async ({ from, to }) => {
        const url = await signGet();
        expectS3Error(await request(tamper(url, from, to)), 400, 'AuthorizationQueryParametersError');
    });

    // Requirement lines (checks 2 and 3): X-Amz-Signature alone makes the request presigned, so check 3 refuses it.
    it('X-Amz-Algorithm removed, X-Amz-Signature kept', async () => {
        const url = await signGet();
        const algorithm = /X-Amz-Algorithm=[^&]*&?/.exec(url)?.[0] ?? 'X-Amz-Algorithm';
        const tampered = tamper(url, algorithm, '');
        expect(new URL(tampered).searchParams.has('X-Amz-Algorithm')).toBe(false);
        expect(new URL(tampered).searchParams.has('X-Amz-Signature')).toBe(true);
        expectS3Error(await request(tampered), 400, 'AuthorizationQueryParametersError');
    });

    it('a repeated SigV4 parameter', async () => {
        await storedObject('k.txt');
        const url = await signGet();
        expectStatus(await request(url), 200);
        expectS3Error(await request(`${url}&X-Amz-Signature=junk`), 400, 'AuthorizationQueryParametersError');
    });
});

describe('check 5: the SigV4 query signature', () => {
    it('a tampered key', async () => {
        const { sign } = serve.current;
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'a.txt' }));
        const result = await request(tamper(url, `/${BUCKET}/a.txt?`, `/${BUCKET}/b.txt?`));
        expectS3Error(result, 403, 'SignatureDoesNotMatch');
    });

    it('a wrong secret', async () => {
        const { secrets, sign } = serve.current;
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));
        secrets.set(ACCESS_KEY_ID, 'not-the-signing-secret');
        expectS3Error(await request(url), 403, 'SignatureDoesNotMatch');
    });

    it('a tampered X-Amz-Expires', async () => {
        const { sign } = serve.current;
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }), { expiresIn: 300 });
        const result = await request(tamper(url, 'X-Amz-Expires=300', 'X-Amz-Expires=3600'));
        expectS3Error(result, 403, 'SignatureDoesNotMatch');
    });

    it('a wrong signed Content-Type', async () => {
        const { sign } = serve.current;
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'x.pdf', ContentType: 'application/pdf' }), {
            signableHeaders: new Set(['content-type']),
        });
        const result = await put(url, Buffer.from('%PDF'), { 'content-type': 'text/plain' });
        expectS3Error(result, 403, 'SignatureDoesNotMatch');
    });

    it('a wrong signed Content-Length', async () => {
        const { sign } = serve.current;
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'three.bin', ContentLength: 3 }));
        expectS3Error(await put(url, Buffer.from('abcd')), 403, 'SignatureDoesNotMatch');
        expectStatus(await put(url, Buffer.from('abc')), 200);
    });

    it('a missing signed If-None-Match', async () => {
        const { sign } = serve.current;
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'once.txt', IfNoneMatch: '*' }));
        expectS3Error(await put(url, Buffer.from('v')), 403, 'SignatureDoesNotMatch');
    });

    it('a changed unhoisted checksum header', async () => {
        const { sign } = serve.current;
        const url = await sign(
            new PutObjectCommand({ Bucket: BUCKET, Key: 'crc.bin', ChecksumCRC64NVME: CHECK_CRC64NVME }),
            { unhoistableHeaders: new Set(['x-amz-checksum-crc64nvme']) },
        );
        const result = await put(url, CHECK_BYTES, { 'x-amz-checksum-crc64nvme': 'AAAAAAAAAAA=' });
        expectS3Error(result, 403, 'SignatureDoesNotMatch');
    });

    it('a URL used with the wrong method', async () => {
        const { sign } = serve.current;
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));
        expectS3Error(await put(url, Buffer.from('v')), 403, 'SignatureDoesNotMatch');
    });
});

describe('check 5: what the canonical request covers, and what it normalizes', () => {
    // Requirement line (check 5): the canonical query covers every parameter but X-Amz-Signature; only the
    // seven SigV4 parameters are refused for repeating (check 3).
    it('a repeated parameter that is not a SigV4 one is unsigned, not malformed', async () => {
        const { sign } = serve.current;
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));
        expectS3Error(await request(`${url}&foo=1&foo=2`), 403, 'SignatureDoesNotMatch');
    });

    it('a signature of the wrong length', async () => {
        const { sign } = serve.current;
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));
        const signature = /X-Amz-Signature=[0-9a-f]{64}/.exec(url)?.[0] ?? 'X-Amz-Signature';
        const result = await request(tamper(url, signature, 'X-Amz-Signature=0000'));
        expectS3Error(result, 403, 'SignatureDoesNotMatch');
    });

    // Requirement line (check 5): "the canonical query" is sorted, so the order a client sends it in is not signed.
    it('reordered query parameters', async () => {
        const { sign } = serve.current;
        await storedObject('k.txt');
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));
        const queryAt = url.indexOf('?');
        const reordered = `${url.slice(0, queryAt)}?${url
            .slice(queryAt + 1)
            .split('&')
            .reverse()
            .join('&')}`;
        expect(reordered).not.toBe(url);

        const result = await request(reordered);
        expectStatus(result, 200);
        expect(result.text).toBe('stored');
    });

    // Requirement line (check 5): signed header values are canonical (trimmed, inner whitespace runs collapsed).
    it('inner whitespace in a signed header value', async () => {
        const { s3, sign } = serve.current;
        const contentType = 'text/plain;  charset=utf-8';
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'spaced.txt', ContentType: contentType }), {
            signableHeaders: new Set(['content-type']),
        });
        expect(signedHeaders(url)).toContain('content-type');

        expectStatus(await put(url, Buffer.from('v'), { 'content-type': contentType }), 200);
        // The header reached the endpoint with both spaces, so the 200 needed the collapse.
        expect(s3.probe.calls[0]?.input).toMatchObject({ ContentType: contentType });
    });

    // Requirement line (check 5): the canonical query is RFC 3986-encoded, which also encodes ( and ).
    it('parentheses in a signed query value', async () => {
        const { sign } = serve.current;
        await storedObject('photo.jpg');
        const disposition = 'attachment; filename="photo (1).jpg"';
        const url = await sign(
            new GetObjectCommand({ Bucket: BUCKET, Key: 'photo.jpg', ResponseContentDisposition: disposition }),
        );
        expect(url).toContain('%281%29');

        const result = await request(url);
        expectStatus(result, 200);
        expect(result.headers.get('content-disposition')).toBe(disposition);
    });
});

describe('checks 6–10: unsigned headers, expiry first, method, path, bucket', () => {
    it('an unsigned x-amz header', async () => {
        const { sign } = serve.current;
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));
        const text = expectS3Error(await put(url, Buffer.from('v'), { 'x-amz-meta-extra': '1' }), 403, 'AccessDenied');
        expect(text).toContain('There were headers present in the request which were not signed');
    });

    it('a method the endpoint does not serve', async () => {
        const { sign } = serve.current;
        const url = await sign(new DeleteObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));
        expectS3Error(await request(url, { method: 'DELETE' }), 405, 'MethodNotAllowed');
    });

    it('a bucket-level path', async () => {
        const { sign } = serve.current;
        const url = await sign(new ListObjectsV2Command({ Bucket: BUCKET }));
        expectS3Error(await request(url), 501, 'NotImplemented');
    });

    it('another bucket', async () => {
        const { sign } = serve.current;
        const url = await sign(new GetObjectCommand({ Bucket: 'other', Key: 'k.txt' }));
        expectS3Error(await request(url), 404, 'NoSuchBucket');
    });

    it('expiry is checked before the method and the bucket', async () => {
        await withServeS3({ rig: { clock: manualClock() } }, async ({ rig, sign }) => {
            const signedNow = { signingDate: new Date(rig.clock.now()), expiresIn: 60 };
            const deleteUrl = await sign(new DeleteObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }), signedNow);
            const otherBucketUrl = await sign(new GetObjectCommand({ Bucket: 'other', Key: 'k.txt' }), signedNow);

            await rig.clock.advance(seconds(61));
            expectS3Error(await request(deleteUrl, { method: 'DELETE' }), 403, 'AccessDenied');
            expectS3Error(await request(otherBucketUrl), 403, 'AccessDenied');
        });
    });
});

interface RawExchange {
    /** Everything read until the socket closed. */
    readonly text: string;
    /** False when the 2 s cap destroyed the socket, not the server. */
    readonly closedByServer: boolean;
}

/**
 * Writes `raw` on a raw socket (then half-closes, unless `halfClose: false`)
 * and returns everything read until the server closes, or 2 s pass.
 */
function rawExchange(origin: string, raw: string, { halfClose = true } = {}): Promise<RawExchange> {
    const { hostname, port } = new URL(origin);
    return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        let closedByServer = true;
        const socket = connect({ host: hostname, port: Number(port) });
        const timer = setTimeout(() => {
            closedByServer = false;
            socket.destroy();
        }, 2_000);
        socket.on('connect', () => (halfClose ? socket.end(raw) : socket.write(raw)));
        socket.on('data', (chunk: Buffer) => chunks.push(chunk));
        // A reset after the response is fine: resolve with whatever was read.
        socket.on('error', () => {});
        socket.on('close', () => {
            clearTimeout(timer);
            resolve({ text: Buffer.concat(chunks).toString('utf8'), closedByServer });
        });
    });
}

/** Raw HTTP/1.1 for a minted URL: its exact path and query, its `Host`, `headers`, a blank line, `body`. */
function rawRequest(method: string, url: string, headers: readonly string[], body = ''): string {
    const { origin, host } = new URL(url);
    return [`${method} ${url.slice(origin.length)} HTTP/1.1`, `Host: ${host}`, ...headers, '', body].join('\r\n');
}

/** PUTs `bytes` as a one-chunk web stream: fetch sends `Transfer-Encoding: chunked` and no `Content-Length`. */
function chunkedPut(url: string, bytes: Uint8Array): Promise<HttpResult> {
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(bytes);
            controller.close();
        },
    });
    return request(url, { method: 'PUT', body, duplex: 'half', signal: AbortSignal.timeout(HANG_BOUND_MS) });
}

describe('checks 11–13: chunked upload, missing length, body length', () => {
    it('a chunked PUT', async () => {
        const { s3, sign } = serve.current;
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'chunked.bin' }));
        expect(signedHeaders(url)).not.toContain('content-length');

        const text = expectS3Error(await chunkedPut(url, CHECK_BYTES), 501, 'NotImplemented');
        expect(text).toContain('A header you provided implies functionality that is not implemented');
        await expect(
            s3.adapter.send(new GetObjectCommand({ Bucket: BUCKET, Key: 'chunked.bin' })),
        ).rejects.toMatchObject({ name: 'NoSuchKey' });
    });

    it('a PUT without Content-Length', async () => {
        const { endpoint, sign } = serve.current;
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'no-length.bin' }));

        const { text } = await rawExchange(endpoint.url, rawRequest('PUT', url, []));

        expect(text).toMatch(/^HTTP\/1\.1 411 /);
        expect(text).toContain('<Code>MissingContentLength</Code>');
    });

    it('a body shorter than Content-Length', async () => {
        const { s3, endpoint, sign } = serve.current;
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'short.bin' }));
        const pathAndQuery = url.slice(endpoint.url.length);
        const raw = [
            `PUT ${pathAndQuery} HTTP/1.1`,
            `Host: ${new URL(endpoint.url).host}`,
            'Content-Length: 10',
            '',
            'abcd',
        ];

        const { text: response } = await rawExchange(endpoint.url, raw.join('\r\n'));

        expect(response).toMatch(/^HTTP\/1\.1 400 /);
        expect(response).toContain('<Code>IncompleteBody</Code>');
        await expect(s3.adapter.send(new GetObjectCommand({ Bucket: BUCKET, Key: 'short.bin' }))).rejects.toMatchObject(
            { name: 'NoSuchKey' },
        );
    });
});

interface SignedChecksum {
    readonly algorithm: ChecksumAlgorithm;
    readonly header: string;
    readonly input: Pick<
        PutObjectCommandInput,
        'ChecksumCRC64NVME' | 'ChecksumCRC32' | 'ChecksumCRC32C' | 'ChecksumSHA256' | 'ChecksumSHA1'
    >;
    readonly value: string;
}

const SIGNED_CHECKSUMS: readonly SignedChecksum[] = [
    {
        algorithm: 'CRC64NVME',
        header: 'x-amz-checksum-crc64nvme',
        input: { ChecksumCRC64NVME: CHECK_CRC64NVME },
        value: CHECK_CRC64NVME,
    },
    { algorithm: 'CRC32', header: 'x-amz-checksum-crc32', input: { ChecksumCRC32: CHECK_CRC32 }, value: CHECK_CRC32 },
    {
        algorithm: 'CRC32C',
        header: 'x-amz-checksum-crc32c',
        input: { ChecksumCRC32C: CHECK_CRC32C },
        value: CHECK_CRC32C,
    },
    {
        algorithm: 'SHA256',
        header: 'x-amz-checksum-sha256',
        input: { ChecksumSHA256: sha256Base64(CHECK_BYTES) },
        value: sha256Base64(CHECK_BYTES),
    },
    {
        algorithm: 'SHA1',
        header: 'x-amz-checksum-sha1',
        input: { ChecksumSHA1: sha1Base64(CHECK_BYTES) },
        value: sha1Base64(CHECK_BYTES),
    },
];

describe('check 15: checksums', () => {
    it.each(SIGNED_CHECKSUMS)(
        'each checksum algorithm, as a signed header: $algorithm',
        async ({ algorithm, header, input, value }) => {
            const { sign } = serve.current;
            const command = new PutObjectCommand({
                Bucket: BUCKET,
                Key: `checksum-${algorithm}.bin`,
                ChecksumAlgorithm: algorithm,
                ...input,
            });
            const url = await sign(command, { unhoistableHeaders: new Set([header]) });
            expect(new URL(url).searchParams.get('X-Amz-SignedHeaders')?.split(';')).toContain(header);

            expectStatus(await put(url, CHECK_BYTES, { [header]: value }), 200);
            expectS3Error(await put(url, OTHER_BYTES, { [header]: value }), 400, 'BadDigest');
        },
    );

    it('a checksum hoisted into the query', async () => {
        const { sign } = serve.current;
        const sha256 = sha256Base64(CHECK_BYTES);
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'hoisted.bin', ChecksumSHA256: sha256 }));
        expect(new URL(url).searchParams.get('x-amz-checksum-sha256')).toBe(sha256);

        expectStatus(await put(url, CHECK_BYTES), 200);
        expectS3Error(await put(url, OTHER_BYTES), 400, 'BadDigest');
    });

    it("a default client's empty-body CRC32 refuses a non-empty upload", async () => {
        const { endpoint, sign } = serve.current;
        const command = (): PutObjectCommand => new PutObjectCommand({ Bucket: BUCKET, Key: 'default-client.bin' });
        const defaultClient = signingClient(endpoint.url, { sdkDefaultChecksums: true });
        const url = await getSignedUrl(defaultClient, command(), { expiresIn: 300 });
        expect(new URL(url).searchParams.get('x-amz-checksum-crc32')).toBe('AAAAAA==');

        expectS3Error(await put(url, CHECK_BYTES), 400, 'BadDigest');
        expectStatus(await put(await sign(command()), CHECK_BYTES), 200);
    });
});

/** CRC-32 of zero bytes: the CRC32 of bytes other than `CHECK_BYTES`, known without a CRC implementation. */
const EMPTY_CRC32 = 'AAAAAA==';

describe('checks 14–15: Content-MD5, and every digest must match', () => {
    /** A PUT URL whose query carries `x-amz-checksum-sha256` and whose signed headers keep `x-amz-checksum-crc32`. */
    function signQuerySha256HeaderCrc32(sha256: string, crc32: string): Promise<string> {
        const command = new PutObjectCommand({
            Bucket: BUCKET,
            Key: 'both.bin',
            ChecksumSHA256: sha256,
            ChecksumCRC32: crc32,
        });
        return serve.current.sign(command, { unhoistableHeaders: new Set(['x-amz-checksum-crc32']) });
    }

    it('Content-MD5', async () => {
        const { sign } = serve.current;
        const md5 = md5Base64(CHECK_BYTES);
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'md5.bin', ContentMD5: md5 }));
        expect(signedHeaders(url)).toContain('content-md5');

        expectStatus(await put(url, CHECK_BYTES, { 'content-md5': md5 }), 200);
        expectS3Error(await put(url, OTHER_BYTES, { 'content-md5': md5 }), 400, 'BadDigest');

        const unsignedMd5 = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'md5-malformed.bin' }));
        expect(signedHeaders(unsignedMd5)).not.toContain('content-md5');
        expectS3Error(await put(unsignedMd5, CHECK_BYTES, { 'content-md5': 'abc' }), 400, 'InvalidDigest');

        // Requirement line (check 14): "the base64 of 16 bytes" — canonical base64 of 3 bytes, and the
        // unpadded base64 of the body's real MD5 (which decodes to 16 bytes but is not their base64).
        const unpadded = md5.replace(/=+$/, '');
        expect(unpadded).toHaveLength(22);
        for (const malformed of ['AAAA', unpadded]) {
            const result = await put(unsignedMd5, CHECK_BYTES, { 'content-md5': malformed });
            expect(result.text, `Content-MD5: ${malformed}`).toContain('<Code>InvalidDigest</Code>');
            expectS3Error(result, 400, 'InvalidDigest');
        }
    });

    it('a header checksum and a query checksum must both match', async () => {
        const sha256 = sha256Base64(CHECK_BYTES);
        const url = await signQuerySha256HeaderCrc32(sha256, CHECK_CRC32);
        expect(new URL(url).searchParams.get('x-amz-checksum-sha256')).toBe(sha256);
        expect(signedHeaders(url)).toContain('x-amz-checksum-crc32');
        expectStatus(await put(url, CHECK_BYTES, { 'x-amz-checksum-crc32': CHECK_CRC32 }), 200);

        const otherCrc32 = await signQuerySha256HeaderCrc32(sha256, EMPTY_CRC32);
        const result = await put(otherCrc32, CHECK_BYTES, { 'x-amz-checksum-crc32': EMPTY_CRC32 });
        expectS3Error(result, 400, 'BadDigest');
    });

    // Requirement line: "All supplied must match; none takes precedence" — the other side: the query one fails.
    it('a query checksum of other bytes refuses despite a matching header checksum', async () => {
        const url = await signQuerySha256HeaderCrc32(sha256Base64(OTHER_BYTES), CHECK_CRC32);
        expectS3Error(await put(url, CHECK_BYTES, { 'x-amz-checksum-crc32': CHECK_CRC32 }), 400, 'BadDigest');
    });
});

describe('refused requests never reach the adapter', () => {
    it('a refused request is not recorded', async () => {
        const { s3, sign } = serve.current;
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'a.txt' }));
        const result = await request(tamper(url, `/${BUCKET}/a.txt?`, `/${BUCKET}/b.txt?`));
        expectS3Error(result, 403, 'SignatureDoesNotMatch');
        expect(s3.probe.calls).toHaveLength(0);
    });

    it('refusals after the headers are not recorded either', async () => {
        const { s3, endpoint, sign } = serve.current;
        const digestUrl = await sign(
            new PutObjectCommand({ Bucket: BUCKET, Key: 'digest.bin', ChecksumSHA256: sha256Base64(CHECK_BYTES) }),
        );
        const plainUrl = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'after-headers.bin' }));

        const badDigest = await put(digestUrl, OTHER_BYTES);
        const chunked = await chunkedPut(plainUrl, CHECK_BYTES);
        const short = await rawExchange(endpoint.url, rawRequest('PUT', plainUrl, ['Content-Length: 10'], 'abcd'));

        expect(
            s3.probe.calls.map((call) => call.commandName),
            'calls recorded on s3.probe',
        ).toEqual([]);
        expectS3Error(badDigest, 400, 'BadDigest');
        expectS3Error(chunked, 501, 'NotImplemented');
        expect(short.text).toMatch(/^HTTP\/1\.1 400 /);
        expect(short.text).toContain('<Code>IncompleteBody</Code>');
    });
});

const CONNECTION_CLOSE = /^Connection: close\r$/im;

/**
 * Byte length of the complete HTTP response at the start of `bytes` (its
 * body framed by `Content-Length`), or `undefined` while it is incomplete.
 */
function completeResponseLength(bytes: Buffer): number | undefined {
    const headerEnd = bytes.indexOf('\r\n\r\n');
    if (headerEnd < 0) return undefined;
    const head = bytes.subarray(0, headerEnd).toString('latin1');
    const total = headerEnd + 4 + Number(/^Content-Length: *(\d+)\r?$/im.exec(head)?.[1] ?? 0);
    return bytes.length >= total ? total : undefined;
}

interface KeepAliveExchange {
    /** The response to `first`, up to its last body byte. */
    readonly first: string;
    /** Everything read after it, until the socket closed. */
    readonly rest: string;
    /** False when the 2 s cap destroyed the socket, not the server. */
    readonly closedByServer: boolean;
}

/**
 * On one raw socket, writes `first`, waits for its complete response, then
 * writes `then` (never half-closing) and reads until the server closes, or
 * 2 s pass.
 */
function keepAliveExchange(origin: string, first: string, then: string): Promise<KeepAliveExchange> {
    const { hostname, port } = new URL(origin);
    return new Promise((resolve) => {
        let received = Buffer.alloc(0);
        let firstLength: number | undefined;
        let closedByServer = true;
        const socket = connect({ host: hostname, port: Number(port) });
        const timer = setTimeout(() => {
            closedByServer = false;
            socket.destroy();
        }, 2_000);
        socket.on('connect', () => socket.write(first));
        socket.on('data', (chunk: Buffer) => {
            received = Buffer.concat([received, chunk]);
            if (firstLength !== undefined) return;
            firstLength = completeResponseLength(received);
            if (firstLength !== undefined) socket.write(then);
        });
        socket.on('error', () => {});
        socket.on('close', () => {
            clearTimeout(timer);
            const at = firstLength ?? received.length;
            resolve({
                first: received.subarray(0, at).toString('utf8'),
                rest: received.subarray(at).toString('utf8'),
                closedByServer,
            });
        });
    });
}

interface MalformedRequest {
    readonly request: string;
    /** Sends the malformed request for a minted GET URL of a stored object; resolves with its exchange. */
    readonly send: (url: string) => Promise<RawExchange>;
}

const MALFORMED_REQUESTS: readonly MalformedRequest[] = [
    {
        request: '(a) a chunked GET, chunk size ZZ',
        send: (url) =>
            rawExchange(new URL(url).origin, rawRequest('GET', url, ['Transfer-Encoding: chunked'], 'ZZ\r\n'), {
                halfClose: false,
            }),
    },
    {
        request: '(b) a GET, 4 of 10 bytes, half-closed',
        send: (url) => rawExchange(new URL(url).origin, rawRequest('GET', url, ['Content-Length: 10'], 'abcd')),
    },
    {
        request: '(c) GARBAGE after a keep-alive GET',
        send: async (url) => {
            const exchange = await keepAliveExchange(
                new URL(url).origin,
                rawRequest('GET', url, []),
                'GARBAGE\r\n\r\n',
            );
            expect(exchange.first, 'the response to the valid GET').toMatch(/^HTTP\/1\.1 200 /);
            return { text: exchange.rest, closedByServer: exchange.closedByServer };
        },
    },
];

describe('requests Node cannot parse, and failures inside the endpoint', () => {
    const rejections = useUnhandledRejections();

    it('an oversized header', async () => {
        const { endpoint, sign } = serve.current;
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));
        const filler = `X-Filler: ${'a'.repeat(20_000)}`;

        const response = await rawExchange(endpoint.url, rawRequest('GET', url, [filler]), { halfClose: false });

        expect(response.text).toMatch(/^HTTP\/1\.1 431 /);
        expect(response.text).toMatch(CONNECTION_CLOSE);
        expect(response.closedByServer, 'the server closed the socket').toBe(true);
    });

    // Requirement line: "… answered as Node answers by default — 431 for oversized headers, 400 otherwise —
    // with Connection: close, and its socket closed."
    it('a request Node cannot parse answers 400 and is closed', async () => {
        const { endpoint } = serve.current;

        const response = await rawExchange(endpoint.url, 'GARBAGE\r\n\r\n', { halfClose: false });

        expect(response.text).toMatch(/^HTTP\/1\.1 400 /);
        expect(response.text).toMatch(CONNECTION_CLOSE);
        expect(response.closedByServer, 'the server closed the socket').toBe(true);
    });

    // Requirement line: "other than the short body of a PUT, check 13 — a GET with a cut-short or malformed
    // body is not check 13".
    it.each(MALFORMED_REQUESTS)('a malformed request that is not a short PUT body: $request', async ({ send }) => {
        const { sign } = serve.current;
        await storedObject('k.txt');
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));

        const response = await send(url);

        expect(response.text).toMatch(/^HTTP\/1\.1 400 /);
        expect(response.text).toMatch(CONNECTION_CLOSE);
        expect(response.text).not.toContain('IncompleteBody');
        expect(response.closedByServer, 'the server closed the socket').toBe(true);
    });

    // Requirement line: "other than the short body of a PUT, check 13" — a parse error while a PUT's socket is
    // still reading its (complete) body is not a short body.
    it('a parse error right after a complete PUT body is not check 13', async () => {
        const { endpoint, sign } = serve.current;
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'pipelined.bin' }));
        // One write: the parser reads the PUT and its body, then fails on GARBAGE in the same pass.
        const raw = `${rawRequest('PUT', url, ['Content-Length: 4'], 'abcd')}GARBAGE\r\n\r\n`;

        const response = await rawExchange(endpoint.url, raw, { halfClose: false });

        // What comes back is the bare 400 alone: it closes the socket before the PUT's own 200 can be written.
        expect(response.text, 'one bare response: status line, headers, no body').toMatch(
            /^HTTP\/1\.1 400 [^\r\n]*\r\n(?:[^\r\n]+\r\n)*\r\n$/,
        );
        expect(response.text).toMatch(CONNECTION_CLOSE);
        expect(response.text).not.toContain('IncompleteBody');
        expect(response.closedByServer, 'the server closed the socket').toBe(true);
    });

    it('a throwing credentials callback', async () => {
        const credentials = (): string => {
            throw new Error('vault down');
        };
        await withServeS3({ credentials }, async ({ sign }) => {
            const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));
            const result = await request(url, { signal: AbortSignal.timeout(HANG_BOUND_MS) });
            const text = expectS3Error(result, 500, 'InternalError');
            expect(text).toContain('<Message>vault down</Message>');
        });
    });

    it('a header value Node cannot write', async () => {
        const { sign } = serve.current;
        await storedObject('x.pdf');
        const url = await sign(
            new GetObjectCommand({
                Bucket: BUCKET,
                Key: 'x.pdf',
                ResponseContentDisposition: 'attachment; filename="日本.pdf"',
            }),
        );

        const result = await rejections.during(() => request(url, { signal: AbortSignal.timeout(HANG_BOUND_MS) }));

        expectS3Error(result, 500, 'InternalError');
    });
});

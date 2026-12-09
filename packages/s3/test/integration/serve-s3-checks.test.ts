/**
 * Delta GH-33 (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md)
 * → "Requirement: The endpoint refuses what S3 refuses" (acceptance items 2
 *   and 3): every row of the check table, failing and passing.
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
import {
    ACCESS_KEY_ID,
    BUCKET,
    CHECK_BYTES,
    CHECK_CRC32,
    CHECK_CRC32C,
    CHECK_CRC64NVME,
    OTHER_BYTES,
    SECRET_ACCESS_KEY,
    expectS3Error,
    expectStatus,
    put,
    request,
    sha1Base64,
    sha256Base64,
    signingClient,
    useServeS3,
} from './serve-s3-fixture.js';

const serve = useServeS3();

/** Replaces exactly one occurrence of `from` in a minted URL. */
function tamper(url: string, from: string, to: string): string {
    expect(url, `minted URL contains ${from}`).toContain(from);
    return url.replace(from, to);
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

describe('checks 6 and 8–10: unsigned headers, method, path, bucket', () => {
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
});

/**
 * Writes `head` + `body` on a raw socket, half-closes, and returns everything
 * read until the server closes (or 2 s pass).
 */
function rawExchange(origin: string, raw: string): Promise<string> {
    const { hostname, port } = new URL(origin);
    return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        const socket = connect({ host: hostname, port: Number(port) });
        const timer = setTimeout(() => socket.destroy(), 2_000);
        socket.on('connect', () => socket.end(raw));
        socket.on('data', (chunk: Buffer) => chunks.push(chunk));
        // A reset after the response is fine: resolve with whatever was read.
        socket.on('error', () => {});
        socket.on('close', () => {
            clearTimeout(timer);
            resolve(Buffer.concat(chunks).toString('utf8'));
        });
    });
}

describe('check 11: body length', () => {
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

        const response = await rawExchange(endpoint.url, raw.join('\r\n'));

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

describe('check 12: checksums', () => {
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

describe('refused requests never reach the adapter', () => {
    it('a refused request is not recorded', async () => {
        const { s3, sign } = serve.current;
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'a.txt' }));
        const result = await request(tamper(url, `/${BUCKET}/a.txt?`, `/${BUCKET}/b.txt?`));
        expectS3Error(result, 403, 'SignatureDoesNotMatch');
        expect(s3.probe.calls).toHaveLength(0);
    });
});

/**
 * Delta GH-33 (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md)
 * → "Requirement: SDK-minted presigned URLs work end to end" and
 *   "Requirement: Response overrides on GET and HEAD" (acceptance item 2).
 *
 * The check table lives in serve-s3-checks.test.ts, expiry in
 * serve-s3-clock.test.ts, probe interaction in serve-s3-probe.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { createProbedPresignerAdapter } from '@hochgi/test-kit-s3';
import {
    BUCKET,
    CHECK_BYTES,
    CHECK_CRC64NVME,
    expectStatus,
    md5Etag,
    put,
    request,
    useServeS3,
    type HttpResult,
} from './serve-s3-fixture.js';

function header(result: HttpResult, name: string): string | null {
    return result.headers.get(name);
}

describe('SDK-minted presigned URLs work end to end', () => {
    const serve = useServeS3();

    it('upload then download, through the presigner adapter', async () => {
        const { rig, s3, client } = serve.current;
        const presigner = rig.attach(createProbedPresignerAdapter({ harness: rig }));
        presigner.probe.always().forward();
        const key = 'uploads/a b/ü+x.pdf';
        const bytes = Buffer.from('%PDF-1.7 served over HTTP');

        const putUrl = await presigner.adapter.signUrl(
            client,
            new PutObjectCommand({ Bucket: BUCKET, Key: key, ContentType: 'application/pdf' }),
            { expiresIn: 300, signableHeaders: new Set(['content-type']) },
        );
        const uploaded = await put(putUrl, bytes, { 'content-type': 'application/pdf' });
        expectStatus(uploaded, 200);
        expect(header(uploaded, 'etag')).toBe(md5Etag(bytes));
        expect(uploaded.text).toBe('');

        const getUrl = await presigner.adapter.signUrl(client, new GetObjectCommand({ Bucket: BUCKET, Key: key }), {
            expiresIn: 300,
        });
        const downloaded = await request(getUrl);
        expectStatus(downloaded, 200);
        expect(downloaded.body).toEqual(bytes);
        expect(header(downloaded, 'content-type')).toBe('application/pdf');
        expect(header(downloaded, 'content-length')).toBe(String(bytes.length));
        expect(header(downloaded, 'etag')).toBe(md5Etag(bytes));
        const lastModified = header(downloaded, 'last-modified');
        expect(lastModified).not.toBeNull();
        expect(new Date(lastModified ?? '').toUTCString(), 'Last-Modified is an HTTP date').toBe(lastModified);

        const stored = await s3.adapter.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
        expect(Buffer.from((await stored.Body?.transformToByteArray()) ?? [])).toEqual(bytes);
    });

    it('a checksum kept as a signed header', async () => {
        const { sign } = serve.current;
        const url = await sign(
            new PutObjectCommand({ Bucket: BUCKET, Key: 'crc64nvme.bin', ChecksumCRC64NVME: CHECK_CRC64NVME }),
            { unhoistableHeaders: new Set(['x-amz-checksum-crc64nvme']) },
        );

        expectStatus(await put(url, CHECK_BYTES, { 'x-amz-checksum-crc64nvme': CHECK_CRC64NVME }), 200);
    });

    it('metadata round-trips', async () => {
        const { sign } = serve.current;
        const putUrl = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'meta.txt', Metadata: { owner: 'u1' } }));
        expect(new URL(putUrl).searchParams.get('x-amz-meta-owner'), 'metadata is hoisted by default').toBe('u1');
        expectStatus(await put(putUrl, Buffer.from('with metadata')), 200);

        const got = await request(await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'meta.txt' })));
        expectStatus(got, 200);
        expect(header(got, 'x-amz-meta-owner')).toBe('u1');
    });

    it('no stored content type', async () => {
        const { sign } = serve.current;
        const putUrl = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'untyped.bin' }));
        expectStatus(await put(putUrl, Buffer.from([0, 1, 2])), 200);

        const got = await request(await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'untyped.bin' })));
        expectStatus(got, 200);
        expect(header(got, 'content-type')).toBe('binary/octet-stream');
    });

    it('HEAD has headers and no body', async () => {
        const { s3, sign } = serve.current;
        const body = 'hello head';
        await s3.adapter.send(
            new PutObjectCommand({ Bucket: BUCKET, Key: 'head.txt', Body: body, ContentType: 'text/plain' }),
        );
        const got = await request(await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'head.txt' })));
        const head = await request(await sign(new HeadObjectCommand({ Bucket: BUCKET, Key: 'head.txt' })), {
            method: 'HEAD',
        });

        expectStatus(got, 200);
        expectStatus(head, 200);
        expect(header(got, 'content-type')).toBe('text/plain');
        expect(header(got, 'content-length')).toBe(String(body.length));
        expect(header(got, 'etag')).toBe(md5Etag(Buffer.from(body)));
        for (const name of ['content-type', 'content-length', 'etag', 'last-modified']) {
            expect(header(head, name), `HEAD ${name}`).toBe(header(got, name));
        }
        expect(head.body).toHaveLength(0);
    });
});

describe('Response overrides on GET and HEAD', () => {
    const serve = useServeS3();

    it('content disposition and type overrides', async () => {
        const { s3, sign } = serve.current;
        await s3.adapter.send(
            new PutObjectCommand({ Bucket: BUCKET, Key: 'x.pdf', Body: '%PDF', ContentType: 'application/pdf' }),
        );
        const url = await sign(
            new GetObjectCommand({
                Bucket: BUCKET,
                Key: 'x.pdf',
                ResponseContentDisposition: 'attachment; filename="x.pdf"',
                ResponseContentType: 'application/octet-stream',
            }),
        );

        const got = await request(url);
        expectStatus(got, 200);
        expect(header(got, 'content-disposition')).toBe('attachment; filename="x.pdf"');
        expect(header(got, 'content-type')).toBe('application/octet-stream');
    });

    // Requirement lines: all six response-* parameters, on GET and on HEAD.
    it.each(['GET', 'HEAD'] as const)('every response-* override sets its header on %s', async (method) => {
        const { s3, sign } = serve.current;
        await s3.adapter.send(
            new PutObjectCommand({ Bucket: BUCKET, Key: 'o.txt', Body: 'override me', ContentType: 'text/plain' }),
        );
        const overrides = {
            Bucket: BUCKET,
            Key: 'o.txt',
            ResponseContentType: 'text/csv',
            ResponseContentDisposition: 'inline',
            ResponseContentLanguage: 'en-GB',
            // `identity`, so fetch has nothing to decode.
            ResponseContentEncoding: 'identity',
            ResponseCacheControl: 'no-store',
            ResponseExpires: new Date(Date.UTC(2030, 0, 1)),
        };
        const url = await sign(method === 'GET' ? new GetObjectCommand(overrides) : new HeadObjectCommand(overrides));

        const result = await request(url, { method });
        expectStatus(result, 200);
        expect({
            'content-type': header(result, 'content-type'),
            'content-disposition': header(result, 'content-disposition'),
            'content-language': header(result, 'content-language'),
            'content-encoding': header(result, 'content-encoding'),
            'cache-control': header(result, 'cache-control'),
            expires: header(result, 'expires'),
        }).toEqual({
            'content-type': 'text/csv',
            'content-disposition': 'inline',
            'content-language': 'en-GB',
            'content-encoding': 'identity',
            'cache-control': 'no-store',
            expires: new URL(url).searchParams.get('response-expires'),
        });
    });
});

/**
 * Delta GH-33 (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md)
 * → "Requirement: HTTP requests go through the probed adapter" (acceptance
 *   item 5): calls recorded on `s3.probe`, and the HTTP response following the
 *   call's settlement (resolved, rejected, pending).
 */
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3ServiceException } from '@aws-sdk/client-s3';
import { seconds } from '@hochgi/test-kit';
import {
    BUCKET,
    HANG_BOUND_MS,
    delay,
    expectS3Error,
    expectStatus,
    md5Etag,
    put,
    request,
    track,
    useServeS3,
    useUnhandledRejections,
    type HttpResult,
} from './serve-s3-fixture.js';

const serve = useServeS3();

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

/** The recorded `input.Body` as a Buffer, or undefined when it is not bytes. */
function bytesIn(input: unknown): Buffer | undefined {
    const body = isRecord(input) ? input.Body : undefined;
    return body instanceof Uint8Array ? Buffer.from(body) : undefined;
}

describe('HTTP requests become commands on s3.probe', () => {
    it('HTTP requests are recorded as commands', async () => {
        const { s3, sign } = serve.current;
        const bytes = Buffer.from('recorded over HTTP');
        const putUrl = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'rec.txt', ContentType: 'text/plain' }), {
            signableHeaders: new Set(['content-type']),
        });
        expectStatus(await put(putUrl, bytes, { 'content-type': 'text/plain' }), 200);
        expectStatus(await request(await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'rec.txt' }))), 200);

        const calls = s3.probe.calls;
        expect(calls.map((call) => call.commandName)).toEqual(['PutObjectCommand', 'GetObjectCommand']);
        expect(calls[0].input).toMatchObject({ Bucket: BUCKET, Key: 'rec.txt', ContentType: 'text/plain' });
        expect(bytesIn(calls[0].input)).toEqual(bytes);
        expect(calls[1].input).toMatchObject({ Bucket: BUCKET, Key: 'rec.txt' });
    });

    // Requirement lines: the command-input table (PUT / GET / HEAD), one send per request.
    it("each request becomes exactly one send with the table's input", async () => {
        const { s3, sign } = serve.current;
        const bytes = Buffer.from('mapped');
        const etag = md5Etag(bytes);
        const putUrl = await sign(
            new PutObjectCommand({
                Bucket: BUCKET,
                Key: 'mapped.txt',
                ContentType: 'text/plain',
                Metadata: { owner: 'u1' },
                IfNoneMatch: '*',
            }),
            { signableHeaders: new Set(['content-type']), unhoistableHeaders: new Set(['x-amz-meta-owner']) },
        );
        const putHeaders = { 'content-type': 'text/plain', 'x-amz-meta-owner': 'u1', 'if-none-match': '*' };
        expectStatus(await put(putUrl, bytes, putHeaders), 200);
        const getUrl = await sign(
            new GetObjectCommand({ Bucket: BUCKET, Key: 'mapped.txt', IfMatch: etag, ResponseContentType: 'text/csv' }),
        );
        expectStatus(await request(getUrl, { headers: { 'if-match': etag } }), 200);
        const headUrl = await sign(new HeadObjectCommand({ Bucket: BUCKET, Key: 'mapped.txt', IfNoneMatch: '"x"' }));
        expectStatus(await request(headUrl, { method: 'HEAD', headers: { 'if-none-match': '"x"' } }), 200);

        const calls = s3.probe.calls;
        expect(calls.map((call) => call.commandName)).toEqual([
            'PutObjectCommand',
            'GetObjectCommand',
            'HeadObjectCommand',
        ]);
        expect(calls[0].input).toMatchObject({
            Bucket: BUCKET,
            Key: 'mapped.txt',
            ContentLength: bytes.length,
            ContentType: 'text/plain',
            Metadata: { owner: 'u1' },
            IfNoneMatch: '*',
        });
        expect(calls[1].input).toMatchObject({
            Bucket: BUCKET,
            Key: 'mapped.txt',
            IfMatch: etag,
            ResponseContentType: 'text/csv',
        });
        expect(calls[2].input).toMatchObject({ Bucket: BUCKET, Key: 'mapped.txt', IfNoneMatch: '"x"' });
    });
});

describe('a rejected call sets the HTTP error', () => {
    it('a probe rejection sets the HTTP status', async () => {
        const { s3, sign } = serve.current;
        s3.probe
            .command(PutObjectCommand)
            .once()
            .reject(
                new S3ServiceException({
                    name: 'SlowDown',
                    $fault: 'server',
                    $metadata: { httpStatusCode: 503 },
                    message: 'Reduce your request rate.',
                }),
            );
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'slow.txt' }));

        const text = expectS3Error(await put(url, Buffer.from('v')), 503, 'SlowDown');
        expect(text).toContain('<Message>Reduce your request rate.</Message>');
        expectStatus(await put(url, Buffer.from('v')), 200);
    });

    it('a plain Error is an internal error', async () => {
        const { s3, sign } = serve.current;
        s3.probe.command(GetObjectCommand).once().reject(new Error('boom'));
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));

        const text = expectS3Error(await request(url), 500, 'InternalError');
        expect(text).toContain('<Message>boom</Message>');
    });

    it('a rejection with no name is an internal error', async () => {
        const { s3, sign } = serve.current;
        s3.probe
            .command(GetObjectCommand)
            .once()
            .reject(Object.assign(new Error('nameless'), { name: '' }));
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));

        const text = expectS3Error(await request(url), 500, 'InternalError');
        expect(text).toContain('<Message>nameless</Message>');
    });

    it('create-only PUT', async () => {
        const { sign } = serve.current;
        const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'once.txt', IfNoneMatch: '*' }));

        expectStatus(await put(url, Buffer.from('first'), { 'if-none-match': '*' }), 200);
        expectS3Error(await put(url, Buffer.from('second'), { 'if-none-match': '*' }), 412, 'PreconditionFailed');
    });

    it('a missing key', async () => {
        const { sign } = serve.current;
        const missing = { Bucket: BUCKET, Key: 'missing.txt' };

        expectS3Error(await request(await sign(new GetObjectCommand(missing))), 404, 'NoSuchKey');
        const head = await request(await sign(new HeadObjectCommand(missing)), { method: 'HEAD' });
        expectStatus(head, 404);
        expect(head.body).toHaveLength(0);
    });

    it('a conditional GET', async () => {
        const { s3, sign } = serve.current;
        const bytes = Buffer.from('unchanged');
        await s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: 'cond.txt', Body: bytes }));
        const etag = md5Etag(bytes);
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'cond.txt', IfNoneMatch: etag }));

        const result = await request(url, { headers: { 'if-none-match': etag } });
        expectStatus(result, 304);
        expect(result.body).toHaveLength(0);
    });
});

describe('a rejected call whose status is not an HTTP error status', () => {
    const rejections = useUnhandledRejections();

    /** Rejects the next GetObject with `httpStatusCode` and makes a valid GET, bounded so a hang fails fast. */
    async function getRejectedWith(httpStatusCode: number): Promise<HttpResult> {
        const { s3, sign } = serve.current;
        s3.probe
            .command(GetObjectCommand)
            .once()
            .reject(
                new S3ServiceException({ name: 'Odd', $fault: 'server', $metadata: { httpStatusCode }, message: 'x' }),
            );
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'k.txt' }));
        return request(url, { signal: AbortSignal.timeout(HANG_BOUND_MS) });
    }

    it.each([0, 1000, 101, Number.NaN])('an out-of-range status falls back to 500: %s', async (httpStatusCode) => {
        expectS3Error(await rejections.during(() => getRejectedWith(httpStatusCode)), 500, 'Odd');
    });

    // Requirement line: "status from the error's $metadata.httpStatusCode when it is an integer from 300 to 599, else 500".
    it.each([
        { httpStatusCode: 299, answered: 500 },
        { httpStatusCode: 300, answered: 300 },
        { httpStatusCode: 599, answered: 599 },
        { httpStatusCode: 600, answered: 500 },
        { httpStatusCode: 503.5, answered: 500 },
    ])('only an integer from 300 to 599 is kept: $httpStatusCode → $answered', async ({ httpStatusCode, answered }) => {
        expectS3Error(await rejections.during(() => getRejectedWith(httpStatusCode)), answered, 'Odd');
    });
});

describe('a resolved call is the HTTP response', () => {
    it('an answered GET serves the answer', async () => {
        const { s3, sign } = serve.current;
        s3.probe.command(GetObjectCommand).once().answer({ Body: 'stubbed', ContentType: 'text/plain' });

        const result = await request(await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'not-stored.txt' })));
        expectStatus(result, 200);
        expect(result.text).toBe('stubbed');
        expect(result.headers.get('content-type')).toBe('text/plain');
    });

    // Requirement lines: every Body form a resolved GET may carry.
    it.each([
        { form: 'a Uint8Array', body: (): unknown => new TextEncoder().encode('form'), text: 'form' },
        { form: 'a string', body: (): unknown => 'form', text: 'form' },
        {
            form: 'an object with transformToByteArray()',
            body: (): unknown => ({ transformToByteArray: async () => new TextEncoder().encode('form') }),
            text: 'form',
        },
        {
            form: 'an object with transformToString()',
            body: (): unknown => ({ transformToString: async () => 'form' }),
            text: 'form',
        },
        {
            form: 'a Node Readable',
            body: (): unknown => Readable.from([Buffer.from('fo'), Buffer.from('rm')]),
            text: 'form',
        },
        {
            form: 'a web ReadableStream',
            body: (): unknown =>
                new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode('form'));
                        controller.close();
                    },
                }),
            text: 'form',
        },
        { form: 'undefined', body: (): unknown => undefined, text: '' },
    ])('a resolved GET serves a Body that is $form', async ({ body, text }) => {
        const { s3, sign } = serve.current;
        s3.probe.command(GetObjectCommand).once().answer({ Body: body() });

        const result = await request(await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'form.txt' })));
        expectStatus(result, 200);
        expect(result.text).toBe(text);
        expect(result.headers.get('content-length')).toBe(String(Buffer.byteLength(text)));
    });

    // Requirement line: "PUT's ETag header is the result's ETag, or the quoted MD5 of the body when the result has none".
    it.each([
        { source: "the result's ETag", result: { ETag: '"from-the-rule"' }, etag: '"from-the-rule"' },
        { source: 'the quoted MD5 when the result has none', result: {}, etag: md5Etag(Buffer.from('answered')) },
    ])('an answered PUT carries $source', async ({ result, etag }) => {
        const { s3, sign } = serve.current;
        s3.probe.command(PutObjectCommand).once().answer(result);

        const uploaded = await put(
            await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'a.txt' })),
            Buffer.from('answered'),
        );
        expectStatus(uploaded, 200);
        expect(uploaded.headers.get('etag')).toBe(etag);
    });
});

describe('a pending call holds the HTTP response', () => {
    it('a parked call holds the HTTP response', async () => {
        const { s3, sign } = serve.current;
        await s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: 'parked.txt', Body: 'held' }));
        s3.probe.command(GetObjectCommand).once().park();

        const inFlight = fetch(await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'parked.txt' })));
        const fetchState = track(inFlight);
        await vi.waitFor(() => expect(s3.probe.command(GetObjectCommand).calls).toHaveLength(1));
        await delay(50);
        expect(fetchState.settled, 'fetch settled while the call was parked').toBe(false);

        s3.probe.drainAndForward();
        const response = await inFlight;
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('held');
    });

    it('an intercepted call is settled by the test', async () => {
        const { s3, sign } = serve.current;
        await s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: 'intercepted.txt', Body: 'captured' }));
        const intercepted = s3.probe.command(GetObjectCommand).expect.intercept({ within: seconds(1) });

        const inFlight = fetch(await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'intercepted.txt' })));
        const fetchState = track(inFlight);
        const pending = await intercepted;
        await delay(50);
        expect(fetchState.settled, 'fetch settled before pending.forward()').toBe(false);

        pending.forward();
        const response = await inFlight;
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('captured');
    });
});

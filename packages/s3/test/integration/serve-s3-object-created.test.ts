/**
 * Delta GH-33 (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md)
 * → "Requirement: onObjectCreated reports each successful PUT" (acceptance
 *   item 6): spy calls, the event, and `console.error` for a failing callback.
 */
import { describe, expect, it, vi, type Mock } from 'vitest';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { manualClock, seconds } from '@hochgi/test-kit';
import type { S3ObjectCreatedEvent } from '@hochgi/test-kit-s3';
import {
    BUCKET,
    delay,
    expectS3Error,
    expectStatus,
    md5Etag,
    put,
    request,
    withServeS3,
    withTimeout,
} from './serve-s3-fixture.js';

const BYTES = Buffer.from('pdf');

function eventSpy(): Mock<(event: S3ObjectCreatedEvent) => void> {
    return vi.fn<(event: S3ObjectCreatedEvent) => void>();
}

describe('onObjectCreated reports each successful PUT', () => {
    it('one event per successful PUT', async () => {
        const clock = manualClock();
        await clock.advance(seconds(1_700_000_000));
        const order: string[] = [];
        const onObjectCreated = vi.fn((_event: S3ObjectCreatedEvent) => {
            order.push('event');
        });

        await withServeS3({ rig: { clock }, onObjectCreated, region: 'eu-west-1' }, async ({ sign }) => {
            const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'a b/ü+x.pdf' }), {
                signingDate: new Date(clock.now()),
            });
            const response = await fetch(url, { method: 'PUT', body: BYTES }).then((answered) => {
                order.push('response');
                return answered;
            });

            expect(response.status).toBe(200);
            expect(order).toEqual(['event', 'response']);
            expect(onObjectCreated).toHaveBeenCalledTimes(1);
            expect(onObjectCreated).toHaveBeenCalledWith({
                eventVersion: '2.1',
                eventSource: 'aws:s3',
                awsRegion: 'eu-west-1',
                eventTime: new Date(clock.now()).toISOString(),
                eventName: 'ObjectCreated:Put',
                s3: {
                    s3SchemaVersion: '1.0',
                    bucket: { name: BUCKET, arn: `arn:aws:s3:::${BUCKET}` },
                    object: { key: 'a+b/%C3%BC%2Bx.pdf', size: 3, eTag: md5Etag(BYTES).slice(1, -1) },
                },
            });
        });
    });

    it('no event for a refused PUT', async () => {
        const onObjectCreated = eventSpy();
        await withServeS3({ onObjectCreated }, async ({ s3, sign }) => {
            const signed = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'refused.txt' }));
            const tampered = signed.replace(`/${BUCKET}/refused.txt?`, `/${BUCKET}/elsewhere.txt?`);
            expectS3Error(await put(tampered, BYTES), 403, 'SignatureDoesNotMatch');

            await s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: 'taken.txt', Body: 'exists' }));
            const createOnly = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'taken.txt', IfNoneMatch: '*' }));
            expectS3Error(await put(createOnly, BYTES, { 'if-none-match': '*' }), 412, 'PreconditionFailed');

            expect(onObjectCreated).not.toHaveBeenCalled();
        });
    });

    it.each([
        {
            form: 'throws',
            callback: (error: Error) => (): void => {
                throw error;
            },
        },
        { form: 'returns a rejected promise', callback: (error: Error) => (): Promise<void> => Promise.reject(error) },
    ])('a throwing callback does not change the response (it $form)', async ({ callback }) => {
        const error = new Error('onObjectCreated failed');
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await withServeS3({ onObjectCreated: callback(error) }, async ({ sign }) => {
                const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'callback.txt' }));
                expectStatus(await put(url, BYTES), 200);
                await vi.waitFor(() => expect(consoleError.mock.calls.flat()).toContain(error));
            });
        } finally {
            consoleError.mockRestore();
        }
    });
});

describe('onObjectCreated: s3.object.key is form-urlencoded per segment', () => {
    /** PUTs `BYTES` to each key in turn and returns the event keys the spy saw. */
    async function eventKeysFor(keys: readonly string[]): Promise<readonly string[]> {
        const onObjectCreated = eventSpy();
        await withServeS3({ onObjectCreated }, async ({ sign }) => {
            for (const key of keys) {
                expectStatus(await put(await sign(new PutObjectCommand({ Bucket: BUCKET, Key: key })), BYTES), 200);
            }
        });
        return onObjectCreated.mock.calls.map(([event]) => event.s3.object.key);
    }

    it('event keys are form-urlencoded per segment', async () => {
        const keys = await eventKeysFor(['photos/photo (1).jpg', "a!'()*~b.txt"]);
        expect(keys).toEqual(['photos/photo+%281%29.jpg', 'a%21%27%28%29*%7Eb.txt']);
    });

    // Requirement line: each '/'-separated segment "serialized as application/x-www-form-urlencoded
    // (as URLSearchParams does …)", joined with '/'. URLSearchParams is the oracle the requirement names.
    it('every printable ASCII character and non-ASCII text is encoded as URLSearchParams does', async () => {
        const printable = Array.from({ length: 0x7f - 0x20 }, (_, offset) => String.fromCharCode(0x20 + offset));
        const keys = [printable.filter((char) => char !== '/').join(''), 'dir é/日本 😀.txt'];
        const formEncoded = (key: string): string =>
            key
                .split('/')
                .map((segment) => new URLSearchParams([['', segment]]).toString().slice(1))
                .join('/');

        expect(await eventKeysFor(keys)).toEqual(keys.map(formEncoded));
    });
});

describe('onObjectCreated: requirement lines without a scenario', () => {
    // "called exactly once for each PUT that answers 2xx (including one answered by a probe rule) and never for any other request".
    it('a PUT answered by a probe rule reports an event; GET and HEAD do not', async () => {
        const onObjectCreated = eventSpy();
        await withServeS3({ onObjectCreated }, async ({ s3, sign }) => {
            s3.probe.command(PutObjectCommand).once().answer({ ETag: '"from-the-rule"' });
            expectStatus(await put(await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'ruled.txt' })), BYTES), 200);
            expect(onObjectCreated).toHaveBeenCalledTimes(1);
            expect(onObjectCreated.mock.calls[0]?.[0]).toMatchObject({
                s3: { object: { key: 'ruled.txt', size: BYTES.length, eTag: 'from-the-rule' } },
            });

            await s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: 'stored.txt', Body: 'x' }));
            const stored = { Bucket: BUCKET, Key: 'stored.txt' };
            expectStatus(await request(await sign(new GetObjectCommand(stored))), 200);
            expectStatus(await request(await sign(new HeadObjectCommand(stored)), { method: 'HEAD' }), 200);
            expect(onObjectCreated).toHaveBeenCalledTimes(1);
        });
    });

    // "`onObjectCreated`, when given, …": without one, a successful PUT reports nothing, not even a failure.
    it('a successful PUT without onObjectCreated logs nothing', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await withServeS3({}, async ({ sign }) => {
                const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'no-callback.txt' }));
                expectStatus(await put(url, BYTES), 200);
                await delay(20);
            });
            expect(consoleError.mock.calls).toEqual([]);
        } finally {
            consoleError.mockRestore();
        }
    });

    // "its returned promise SHALL NOT be awaited".
    it('a callback promise that never settles does not hold the response', async () => {
        const onObjectCreated = (): Promise<void> => new Promise<void>(() => {});
        await withServeS3({ onObjectCreated }, async ({ sign }) => {
            const url = await sign(new PutObjectCommand({ Bucket: BUCKET, Key: 'unawaited.txt' }));
            expectStatus(await withTimeout(put(url, BYTES), 2_000, 'PUT with a pending onObjectCreated'), 200);
        });
    });
});

/**
 * Delta GH-33 (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md)
 * → MODIFIED "Requirement: In-memory GetObject Body matches the SDK's Node
 *   Body" (acceptance item 7).
 *
 * The SDK's Node `sdkStreamMixin` lets a Body be transformed once: the three
 * helpers share one flag, and the web stream refuses a Readable that is
 * already flowing. The backing's Body follows it.
 */
import { PassThrough, Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { createRig, type Rig } from '@hochgi/test-kit';
import { createProbedS3Adapter, type ProbedS3Adapter } from '@hochgi/test-kit-s3';

const BUCKET = 'body-helpers-bucket';
const KEY = 'body.txt';
/** Non-ASCII, so the UTF-8 default of transformToString is exercised. */
const STORED = 'stored body: ü, ß, €';

const ALREADY_TRANSFORMED = /^The stream has already been transformed\.$/;
const CONSUMED_BY_OTHERS = /^The stream has been consumed by other callbacks\.$/;

type Helper = 'transformToByteArray' | 'transformToString' | 'transformToWebStream';
const HELPERS: readonly Helper[] = ['transformToByteArray', 'transformToString', 'transformToWebStream'];
const ORDERED_PAIRS = HELPERS.flatMap((first) => HELPERS.map((second) => ({ first, second })));

describe("GetObject Body matches the SDK's Node Body", () => {
    let rig: Rig;
    let s3: ProbedS3Adapter;

    beforeEach(async () => {
        rig = createRig();
        s3 = rig.attach(createProbedS3Adapter({ harness: rig, bucket: BUCKET }));
        await s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: KEY, Body: STORED }));
    });

    afterEach(async () => {
        await rig.close();
    });

    /** A fresh GetObject Body, asserted to be a Node Readable (which also narrows its type). */
    async function nodeBody(key = KEY) {
        const { Body } = await s3.adapter.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
        if (!(Body instanceof Readable)) throw new Error('GetObject Body is not a Node Readable');
        return Body;
    }

    type NodeBody = Awaited<ReturnType<typeof nodeBody>>;

    async function call(body: NodeBody, helper: Helper): Promise<void> {
        if (helper === 'transformToWebStream') {
            body.transformToWebStream();
            return;
        }
        await body[helper]();
    }

    async function expectAlreadyTransformed(body: NodeBody, helper: Helper): Promise<void> {
        if (helper === 'transformToWebStream') {
            expect(() => body.transformToWebStream()).toThrow(ALREADY_TRANSFORMED);
            return;
        }
        await expect(body[helper]()).rejects.toThrow(ALREADY_TRANSFORMED);
    }

    it('transformToWebStream yields the stored bytes', async () => {
        const reader = (await nodeBody()).transformToWebStream().getReader();
        const chunks: Uint8Array[] = [];
        for (let next = await reader.read(); !next.done; next = await reader.read()) {
            chunks.push(next.value);
        }
        expect(Buffer.concat(chunks)).toEqual(Buffer.from(STORED));
    });

    it.each(ORDERED_PAIRS)('a second transform throws: $first, then $second', async ({ first, second }) => {
        const body = await nodeBody();
        await call(body, first);
        await expectAlreadyTransformed(body, second);
    });

    it.each([
        { how: 'resume()', start: (body: Readable) => body.resume() },
        { how: 'pipe()', start: (body: Readable) => body.pipe(new PassThrough()) },
        { how: "a 'data' listener", start: (body: Readable) => body.on('data', () => {}) },
    ])('web stream after the Readable started flowing: $how', async ({ start }) => {
        const body = await nodeBody();
        start(body);
        expect(() => body.transformToWebStream()).toThrow(CONSUMED_BY_OTHERS);
    });

    // 'base64' is an encoding Buffer knows; 'windows-1252' is a label only TextDecoder knows.
    it('Buffer and TextDecoder encodings', async () => {
        await s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: 'plain.txt', Body: 'stored' }));

        // Separate Bodies: each can be transformed once.
        expect(await (await nodeBody('plain.txt')).transformToString('base64')).toBe('c3RvcmVk');
        expect(await (await nodeBody('plain.txt')).transformToString('windows-1252')).toBe('stored');
    });

    it('each GetObject has its own Body', async () => {
        const first = await nodeBody();
        const second = await nodeBody();
        expect(first).not.toBe(second);
        expect(await first.transformToString()).toBe(STORED);
        expect(await second.transformToString()).toBe(STORED);
    });
});

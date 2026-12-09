/**
 * Delta GH-33 (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md)
 * → "Requirement: serveS3 starts a loopback S3 endpoint over a probed S3 adapter",
 *   scenario "no listener exists until serveS3 is called" (acceptance item 1).
 *
 * The scenario counts listeners *before* the package is imported, so this
 * file imports `@hochgi/test-kit-s3` dynamically, after the baseline. It must
 * not import the package (or `serve-s3-fixture.ts`, which does) statically.
 */
import { describe, expect, it } from 'vitest';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { createRig } from '@hochgi/test-kit';

const BUCKET = 'serve-s3-opt-in-bucket';

function listeningServers(): number {
    return process.getActiveResourcesInfo().filter((resource) => resource === 'TCPServerWrap').length;
}

describe('serveS3 is opt-in', () => {
    it('no listener exists until serveS3 is called', async () => {
        const before = listeningServers();
        const { createProbedS3Adapter, serveS3 } = await import('@hochgi/test-kit-s3');
        const rig = createRig();
        try {
            const s3 = rig.attach(createProbedS3Adapter({ harness: rig, bucket: BUCKET }));
            await s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: 'k', Body: 'in-process' }));
            const got = await s3.adapter.send(new GetObjectCommand({ Bucket: BUCKET, Key: 'k' }));
            expect(await got.Body?.transformToString()).toBe('in-process');
            expect(listeningServers()).toBe(before);

            await rig.attach(serveS3({ harness: rig, s3, credentials: () => undefined }));
            expect(listeningServers()).toBe(before + 1);
        } finally {
            await rig.close();
        }
    });
});

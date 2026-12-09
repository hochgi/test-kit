/**
 * Delta GH-33 (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md)
 * → "Requirement: Expiry follows the injected clock" (acceptance item 4).
 *
 * Each test builds its own rig: the clock is what varies.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { manualClock, realClock, seconds } from '@hochgi/test-kit';
import { BUCKET, expectS3Error, expectStatus, request, withServeS3, type ServeS3Fixture } from './serve-s3-fixture.js';

const KEY = 'clock.txt';

async function storeObject({ s3 }: ServeS3Fixture): Promise<void> {
    await s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: KEY, Body: 'tick' }));
}

function getCommand(): GetObjectCommand {
    return new GetObjectCommand({ Bucket: BUCKET, Key: KEY });
}

describe('Expiry follows the injected clock', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('manual clock', async () => {
        await withServeS3({ rig: { clock: manualClock() } }, async (fixture) => {
            const { rig, sign } = fixture;
            await storeObject(fixture);
            const url = await sign(getCommand(), { signingDate: new Date(rig.clock.now()), expiresIn: 300 });

            expectStatus(await request(url), 200);
            await rig.clock.advance(seconds(300));
            expectStatus(await request(url), 200);
            await rig.clock.advance(seconds(1));
            const text = expectS3Error(await request(url), 403, 'AccessDenied');
            expect(text).toContain('Request has expired');
        });
    });

    it('Vitest fake timers', async () => {
        // Before createRig(), so the rig auto-detects viFakeClock.
        vi.useFakeTimers();
        await withServeS3({}, async (fixture) => {
            const { rig, sign } = fixture;
            await storeObject(fixture);
            // No signingDate: the SDK reads the faked Date.
            const url = await sign(getCommand(), { expiresIn: 300 });

            expectStatus(await request(url), 200);
            await rig.clock.advance(seconds(301));
            expectS3Error(await request(url), 403, 'AccessDenied');
        });
    });

    it("an explicit clock option wins over the rig's", async () => {
        const clock = manualClock();
        await withServeS3({ rig: { clock: realClock() }, clock }, async (fixture) => {
            await storeObject(fixture);
            const url = await fixture.sign(getCommand(), { signingDate: new Date(0), expiresIn: 60 });

            expectStatus(await request(url), 200);
            await clock.advance(seconds(61));
            expectS3Error(await request(url), 403, 'AccessDenied');
        });
    });

    // Requirement line: "A URL whose X-Amz-Date is after clock.now() SHALL NOT be refused for that."
    it('a URL signed after clock.now() is not refused for that', async () => {
        await withServeS3({ rig: { clock: manualClock() } }, async (fixture) => {
            await storeObject(fixture);
            const anHourAhead = new Date(fixture.rig.clock.now() + 3_600_000);
            const url = await fixture.sign(getCommand(), { signingDate: anHourAhead, expiresIn: 60 });

            expectStatus(await request(url), 200);
        });
    });
});

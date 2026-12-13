/**
 * Delta GH-33 (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md)
 * → "Requirement: serveS3 starts a loopback S3 endpoint over a probed S3 adapter"
 *   and "Requirement: The endpoint closes with the rig" (acceptance item 1).
 *
 * The opt-in scenario ("no listener exists until serveS3 is called") lives in
 * serve-s3-opt-in.test.ts: it must import the package after its baseline.
 *
 * Delta GH-35 (docs/internal/spec/deltas/GH-35-core-close-refused-attach.md)
 * → MODIFIED "Requirement: Rig lifecycle behaviour", bullet "Refused objects
 *   are closed" (acceptance item 2): the two serveS3 scenarios, in "An endpoint
 *   the rig refuses is closed". The core scenarios are in
 *   packages/core/test/unit/rig-attach-refused.test.ts.
 */
import { createServer } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { createRig } from '@hochgi/test-kit';
import { createProbedS3Adapter, serveS3, type S3Endpoint } from '@hochgi/test-kit-s3';
import {
    BUCKET,
    expectStatus,
    listeningServers,
    request,
    startServeS3,
    useServeS3,
    withServeS3,
    withTimeout,
} from './serve-s3-fixture.js';

/** A port that was free a moment ago: bound by a throwaway listener, then released. */
async function freePort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    if (address === null || typeof address === 'string') throw new Error('expected an AddressInfo');
    return address.port;
}

/** A throwaway listener holding a port on 127.0.0.1, until `release()`. */
async function heldPort(): Promise<{ readonly port: number; release(): Promise<void> }> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const release = (): Promise<void> =>
        new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    if (address === null || typeof address === 'string') {
        await release();
        throw new Error('expected an AddressInfo');
    }
    return { port: address.port, release };
}

function nextLoopTurn(): Promise<void> {
    return new Promise<void>((resolve) => setImmediate(resolve));
}

/**
 * `listeningServers()` once no closed listener is still counted: libuv
 * releases a closed listening handle a loop turn after closing it (an earlier
 * test's endpoint included), so the count is taken after a few turns.
 */
async function settledListeningServers(): Promise<number> {
    for (let turn = 0; turn < 3; turn += 1) await nextLoopTurn();
    return listeningServers();
}

/** Waits up to `turns` event-loop turns for `listeningServers()` to be `count`; returns the last count. */
async function listeningServersSettleTo(count: number, turns = 10): Promise<number> {
    for (let turn = 0; turn < turns && listeningServers() !== count; turn += 1) await nextLoopTurn();
    return listeningServers();
}

const CONNECTION_REFUSED = { cause: { code: 'ECONNREFUSED' } };

/** A `fetch` to `url` resolving to the status once the body is read, so an answered poll frees its socket. */
async function fetchStatus(url: string): Promise<number> {
    const response = await fetch(url);
    await response.arrayBuffer();
    return response.status;
}

describe('serveS3 starts a loopback endpoint', () => {
    const serve = useServeS3();

    it('url is a loopback http origin', () => {
        const { endpoint } = serve.current;
        expect(endpoint.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
        expect(Number(/:(\d+)$/.exec(endpoint.url)?.[1])).not.toBe(0);
    });

    it('an explicit port is used', async () => {
        const port = await freePort();
        await withServeS3({ port }, async ({ endpoint }) => {
            expect(endpoint.url).toMatch(new RegExp(`:${port}$`));
        });
    });

    // Requirement line: "… and SHALL reject with the listen error (e.g. EADDRINUSE) when it cannot".
    it('a port in use rejects', async () => {
        const held = await heldPort();
        const rig = createRig();
        try {
            const before = await settledListeningServers();
            const s3 = rig.attach(createProbedS3Adapter({ harness: rig, bucket: BUCKET }));

            const serving = serveS3({ harness: rig, s3, credentials: () => undefined, port: held.port });

            await expect(withTimeout(serving, 2_000, 'serveS3 on a port in use')).rejects.toMatchObject({
                code: 'EADDRINUSE',
            });
            expect(await listeningServersSettleTo(before), 'listening TCP servers after the rejection').toBe(before);
        } finally {
            await rig.close();
            await held.release();
        }
    });

    // Requirement line: "serveS3 SHALL NOT call rig.attach itself".
    it('serveS3 does not attach the endpoint to the rig itself', async () => {
        const before = listeningServers();
        const rig = createRig();
        let endpoint: S3Endpoint | undefined;
        try {
            const s3 = rig.attach(createProbedS3Adapter({ harness: rig, bucket: BUCKET }));
            endpoint = await serveS3({ harness: rig, s3, credentials: () => undefined });
            await rig.close();
            expect(listeningServers()).toBe(before + 1);
        } finally {
            await rig.close();
            await endpoint?.close();
        }
    });

    // Requirement line: "endpoint.reset() SHALL resolve and change nothing".
    it('endpoint.reset() resolves and changes nothing', async () => {
        const { s3, endpoint, sign } = serve.current;
        await s3.adapter.send(new PutObjectCommand({ Bucket: BUCKET, Key: 'kept.txt', Body: 'still here' }));
        const url = await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'kept.txt' }));

        await expect(endpoint.reset()).resolves.toBeUndefined();

        const got = await request(url);
        expectStatus(got, 200);
        expect(got.text).toBe('still here');
    });
});

describe('The endpoint closes with the rig', () => {
    it('close stops listening', async () => {
        const before = listeningServers();
        await withServeS3({}, async ({ endpoint }) => {
            // An answered request leaves a keep-alive socket open; close must still finish.
            await request(endpoint.url);
            await withTimeout(endpoint.close(), 2_000, 'endpoint.close()');

            await expect(fetch(endpoint.url)).rejects.toMatchObject(CONNECTION_REFUSED);
            expect(listeningServers()).toBe(before);
            await expect(endpoint.close()).resolves.toBeUndefined();
        });
    });

    it('close drops a request held by a parked call', async () => {
        await withServeS3({}, async ({ s3, endpoint, sign }) => {
            s3.probe.command(GetObjectCommand).once().park();
            const inFlight = fetch(await sign(new GetObjectCommand({ Bucket: BUCKET, Key: 'parked.txt' })));
            const dropped = expect(inFlight).rejects.toThrow();
            await vi.waitFor(() => expect(s3.probe.command(GetObjectCommand).calls).toHaveLength(1));

            await withTimeout(endpoint.close(), 2_000, 'endpoint.close() with a parked call');

            await dropped;
        });
    });

    it('rig.close closes an attached endpoint', async () => {
        const { rig, endpoint } = await startServeS3();
        try {
            await rig.close();
            await expect(fetch(endpoint.url)).rejects.toMatchObject(CONNECTION_REFUSED);
        } finally {
            await endpoint.close();
        }
    });
});

/** `rig.attach`'s refusal: an `Error` (prototype, name and message compared) whose message is exactly `Harness is closed.`. */
function refusal(): Error {
    return new Error('Harness is closed.');
}

describe('An endpoint the rig refuses is closed', () => {
    it('a serveS3 endpoint passed to a closed rig stops listening', async () => {
        const rig = createRig();
        const s3 = rig.attach(createProbedS3Adapter({ harness: rig, bucket: BUCKET }));
        await rig.close();
        const before = await settledListeningServers();
        const serving = serveS3({ harness: rig, s3, credentials: () => undefined });
        try {
            expect(() => rig.attach(serving)).toThrow(refusal());
            const { url } = await serving;

            await vi.waitFor(() => expect(fetchStatus(url)).rejects.toMatchObject(CONNECTION_REFUSED), {
                timeout: 2_000,
                interval: 20,
            });
            await vi.waitFor(() => expect(listeningServers()).toBe(before), { timeout: 2_000, interval: 20 });
        } finally {
            // The scenario's caller gets no endpoint handle; the test keeps `serving` so a red run leaks no listener.
            const endpoint = await serving.catch(() => undefined);
            await endpoint?.close();
        }
    });

    it('a serveS3 endpoint that resolves after rig.close is closed before the rejection', async () => {
        const rig = createRig();
        const s3 = rig.attach(createProbedS3Adapter({ harness: rig, bucket: BUCKET }));
        const before = await settledListeningServers();
        const serving = serveS3({ harness: rig, s3, credentials: () => undefined });
        try {
            const p = rig.attach(serving);
            const refused = expect(p).rejects.toThrow(refusal());
            await rig.close();
            await refused;

            expect(listeningServers(), 'listening TCP servers right after the rejection').toBe(before);
        } finally {
            await rig.close();
            const endpoint = await serving.catch(() => undefined);
            await endpoint?.close();
        }
    });
});

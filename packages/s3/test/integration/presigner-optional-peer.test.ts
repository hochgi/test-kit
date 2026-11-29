/**
 * GH-19: `@aws-sdk/s3-request-presigner` stays an optional peer, loaded
 * lazily (dynamic `import()`) only when a presign call is forwarded.
 *
 * Module mocking needs isolation, so this file is separate from
 * probed-presigner.test.ts. Each test calls `vi.resetModules()`, installs a
 * `vi.doMock` for the presigner, and then dynamically imports the kit. The
 * kit resolves through the workspace symlink into `packages/s3/dist`, which
 * Vitest inlines (it is not under node_modules), so imports made from inside
 * the built module go through the mocker too.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Rig } from '@hochgi/test-kit';
import type * as CoreNamespace from '@hochgi/test-kit';
import type * as S3KitNamespace from '@hochgi/test-kit-s3';

type CoreModule = typeof CoreNamespace;
type S3KitModule = typeof S3KitNamespace;

const PRESIGNER = '@aws-sdk/s3-request-presigner';

// Fake static credentials: never touches the default credential chain.
const client = new S3Client({
    region: 'us-east-1',
    credentials: { accessKeyId: 'AKIDPEER', secretAccessKey: 'secret' },
});

let rig: Rig | undefined;

afterEach(async () => {
    await rig?.close();
    rig = undefined;
    vi.doUnmock(PRESIGNER);
    vi.resetModules();
});

/** Fresh copies of core + kit, imported after the presigner mock is installed. */
async function loadKit(): Promise<{ core: CoreModule; kit: S3KitModule }> {
    const core = await import('@hochgi/test-kit');
    const kit = await import('@hochgi/test-kit-s3');
    return { core, kit };
}

function mockPresignerMissing(): { readonly importAttempts: () => number; readonly importError: Error } {
    let attempts = 0;
    const importError = new Error(`Cannot find module '${PRESIGNER}'`);
    vi.resetModules();
    vi.doMock(PRESIGNER, () => {
        attempts += 1;
        throw importError;
    });
    return { importAttempts: () => attempts, importError };
}

async function settle(promise: Promise<string>): Promise<{ value: string } | { error: unknown }> {
    return promise.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
    );
}

describe('the presigner peer stays optional and loads lazily', () => {
    it('forward without the optional peer rejects with a clear error', async () => {
        const peer = mockPresignerMissing();
        const { core, kit } = await loadKit();
        rig = core.createRig();
        const presigner = rig.attach(kit.createProbedPresignerAdapter({ harness: rig }));
        presigner.probe.always().forward();

        const outcome = await settle(
            presigner.adapter.signUrl(client, new PutObjectCommand({ Bucket: 'b', Key: 'k' }), { expiresIn: 60 }),
        );

        expect('error' in outcome).toBe(true);
        const error = 'error' in outcome ? outcome.error : undefined;
        expect(error).toBeInstanceOf(Error);
        expect(Object.getPrototypeOf(error)).toBe(Error.prototype);
        expect((error as Error).message).toContain(PRESIGNER);
        expect((error as Error).message).toContain('PutObjectCommand');
        // `cause` is the original rejection of `import()`. Under vi.doMock that
        // rejection is Vitest's mocker wrapper, whose own `cause` is the error
        // the mock factory threw (verified), so identity is asserted one level down.
        const cause = (error as Error).cause;
        expect(cause).toBeInstanceOf(Error);
        expect((cause as Error).cause).toBe(peer.importError);
    });

    it('answering does not need the optional peer', async () => {
        const peer = mockPresignerMissing();
        const { core, kit } = await loadKit();
        rig = core.createRig();
        const presigner = rig.attach(kit.createProbedPresignerAdapter({ harness: rig }));
        presigner.probe.always().answer('https://x');

        const url = await presigner.adapter.signUrl(client, new PutObjectCommand({ Bucket: 'b', Key: 'k' }));

        expect(url).toBe('https://x');
        expect(peer.importAttempts()).toBe(0);
    });

    it('importing the kit, creating either adapter, and rejecting do not need the optional peer', async () => {
        const peer = mockPresignerMissing();
        const { core, kit } = await loadKit();
        rig = core.createRig();
        rig.attach(kit.createProbedS3Adapter({ harness: rig, bucket: 'b' }));
        const presigner = rig.attach(kit.createProbedPresignerAdapter({ harness: rig }));
        const denied = new Error('denied');
        presigner.probe.always().reject(denied);

        const outcome = await settle(
            presigner.adapter.signUrl(client, new PutObjectCommand({ Bucket: 'b', Key: 'k' })),
        );

        expect(outcome).toEqual({ error: denied });
        expect(peer.importAttempts()).toBe(0);
    });

    it('forward passes the recorded client, command and options to getSignedUrl verbatim', async () => {
        const getSignedUrl = vi.fn(async (..._args: readonly unknown[]): Promise<string> => 'https://signed-by-sdk');
        let importAttempts = 0;
        vi.resetModules();
        vi.doMock(PRESIGNER, () => {
            importAttempts += 1;
            return { getSignedUrl };
        });
        const { core, kit } = await loadKit();
        rig = core.createRig();
        const presigner = rig.attach(kit.createProbedPresignerAdapter({ harness: rig }));
        expect(importAttempts).toBe(0);
        presigner.probe.always().forward();

        const command = new PutObjectCommand({ Bucket: 'b', Key: 'k' });
        const options = { expiresIn: 900, unhoistableHeaders: new Set(['x-amz-checksum-crc64nvme']) };
        const withOptions = await presigner.adapter.signUrl(client, command, options);
        const bare = new PutObjectCommand({ Bucket: 'b', Key: 'bare' });
        const withoutOptions = await presigner.adapter.signUrl(client, bare);

        expect(withOptions).toBe('https://signed-by-sdk');
        expect(withoutOptions).toBe('https://signed-by-sdk');
        expect(importAttempts).toBe(1);
        expect(getSignedUrl).toHaveBeenCalledTimes(2);
        const [first, second] = getSignedUrl.mock.calls;
        expect(first[0]).toBe(client);
        expect(first[1]).toBe(command);
        expect(first[2]).toBe(options);
        expect(second[0]).toBe(client);
        expect(second[1]).toBe(bare);
        expect(second[2]).toBeUndefined();
    });
});

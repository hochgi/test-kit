/**
 * Translated from v1 packages/s3/test/probed-presigner.test.ts to v2 grammar,
 * extended for GH-19 (record the client, forward to the real getSignedUrl).
 *
 * A presign call with no rule parks until the test settles it. An explicit
 * forward (`always().forward()`, `once().forward()`, `pending.forward()`,
 * `drainAndForward()`) signs for real: the SDK's `getSignedUrl` runs with the
 * recorded client, command and options. Forwarded tests use a real `S3Client`
 * with fake static credentials, so signing is offline crypto and never reaches
 * the default credential chain or the network.
 *
 * v1 mapping:
 *   createProbedPresigner()           → rig.attach(createProbedPresignerAdapter({ harness: rig }))
 *   probed.presigner                  → presigner.adapter
 *   probed.probe                      → presigner.probe
 *   probe.alwaysAnswer(fn)            → probe.always().answerWith(fn)
 *   probe.whenCalled(C).thenAnswer    → probe.command(C).once().answer
 *   probe.whenCalled(C).thenReject    → probe.command(C).once().reject
 *   probe.expectNext()                → probe.expect.intercept()
 *   probe.clearBehavior()             → (no-op; presigner has no default rule)
 *   PresignCallInput                  → PresignCall (call.commandInput, call.options, call.client)
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createRig, type Rig } from '@hochgi/test-kit';
import { createProbedPresignerAdapter, parsePresignedUrl, type ProbedPresignerAdapter } from '@hochgi/test-kit-s3';

// Never forwarded: it has no credentials, so it only meets answer/reject.
const dummyClient = new S3Client({ region: 'us-east-1' });

interface StaticCredentials {
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly sessionToken?: string;
}

/** A real SDK client with explicit fake static credentials: offline SigV4 only. */
function realClient(
    credentials: StaticCredentials,
    extra: { readonly requestChecksumCalculation?: 'WHEN_REQUIRED' | 'WHEN_SUPPORTED' } = {},
): S3Client {
    return new S3Client({ region: 'us-east-1', credentials, ...extra });
}

function queryOf(url: string): URLSearchParams {
    return new URL(url).searchParams;
}

function signedHeadersOf(url: string): string[] {
    return (queryOf(url).get('X-Amz-SignedHeaders') ?? '').split(';');
}

/** Registers a fresh rig + presigner per test; closes the rig in afterEach. */
function usePresigner(): { readonly presigner: ProbedPresignerAdapter } {
    const ctx: { rig?: Rig; presigner?: ProbedPresignerAdapter } = {};
    beforeEach(() => {
        ctx.rig = createRig();
        ctx.presigner = ctx.rig.attach(createProbedPresignerAdapter({ harness: ctx.rig }));
    });
    afterEach(async () => {
        await ctx.rig?.close();
    });
    return {
        get presigner(): ProbedPresignerAdapter {
            if (!ctx.presigner) throw new Error('presigner used outside a test');
            return ctx.presigner;
        },
    };
}

// eslint-disable-next-line max-lines-per-function -- existing test suite over the published budget; extract on next touch
describe('createProbedPresignerAdapter', () => {
    let rig: Rig;
    let presigner: ProbedPresignerAdapter;

    beforeEach(() => {
        rig = createRig();
        presigner = rig.attach(createProbedPresignerAdapter({ harness: rig }));
    });

    afterEach(async () => {
        await rig.close();
    });

    describe('default behavior — no rule, calls park', () => {
        it('park: a call without any rule hangs until the safety timeout', async () => {
            // No rule installed; the call should park indefinitely. We verify that
            // the call has reached the probe, then drain it explicitly.
            const cmd = new GetObjectCommand({ Bucket: 'b', Key: 'k' });
            const urlPromise = presigner.adapter.signUrl(dummyClient, cmd, { expiresIn: 60 });

            const pending = await presigner.probe.expect.intercept();
            expect(pending.commandName).toBe('GetObjectCommand');
            pending.answer('https://stubbed-by-test');

            await expect(urlPromise).resolves.toBe('https://stubbed-by-test');
        });
    });

    describe('always().answerWith — dynamic per-call URL', () => {
        it('returns a URL computed from command input and options', async () => {
            presigner.probe.always().answerWith((call) => {
                const { Bucket, Key } = call.commandInput as { Bucket: string; Key: string };
                return `https://fake/${Bucket}/${Key}?expires=${call.options?.expiresIn ?? 'default'}`;
            });

            const url = await presigner.adapter.signUrl(
                dummyClient,
                new GetObjectCommand({ Bucket: 'docs', Key: 'file.pdf' }),
                { expiresIn: 3600 },
            );

            expect(url).toBe('https://fake/docs/file.pdf?expires=3600');
        });

        it('records every call with commandName + commandInput + options', async () => {
            presigner.probe.always().answerWith(() => 'https://fake');

            await presigner.adapter.signUrl(
                dummyClient,
                new PutObjectCommand({ Bucket: 'b', Key: 'k', ContentType: 'image/png' }),
                { expiresIn: 900 },
            );
            await presigner.adapter.signUrl(dummyClient, new GetObjectCommand({ Bucket: 'b', Key: 'k' }), {
                expiresIn: 60,
            });

            expect(presigner.probe.calls).toHaveLength(2);
            expect(presigner.probe.calls[0].commandName).toBe('PutObjectCommand');
            expect(presigner.probe.calls[0].commandInput).toMatchObject({
                Bucket: 'b',
                Key: 'k',
                ContentType: 'image/png',
            });
            expect(presigner.probe.calls[0].options).toEqual({ expiresIn: 900 });
            expect(presigner.probe.calls[1].commandName).toBe('GetObjectCommand');
            expect(presigner.probe.calls[1].options).toEqual({ expiresIn: 60 });
        });
    });

    describe('command(C).once().answer — one-shot override', () => {
        it('overrides the next matching call exactly once', async () => {
            presigner.probe.always().answerWith(() => 'https://default');
            presigner.probe.command(GetObjectCommand).once().answer('https://one-shot');

            const first = await presigner.adapter.signUrl(dummyClient, new GetObjectCommand({ Bucket: 'b', Key: 'k' }));
            const second = await presigner.adapter.signUrl(
                dummyClient,
                new GetObjectCommand({ Bucket: 'b', Key: 'k' }),
            );

            expect(first).toBe('https://one-shot');
            expect(second).toBe('https://default');
        });
    });

    describe('command(C).once().reject — error paths', () => {
        it('rejects the next matching call with the given error', async () => {
            presigner.probe.command(PutObjectCommand).once().reject(new Error('STS expired'));

            await expect(
                presigner.adapter.signUrl(dummyClient, new PutObjectCommand({ Bucket: 'b', Key: 'k' })),
            ).rejects.toThrow('STS expired');
        });
    });

    describe('expect.intercept (capturing waiter)', () => {
        it('captures the next call and resolves with a test-provided URL', async () => {
            const pendingPromise = presigner.probe.expect.intercept();
            const urlPromise = presigner.adapter.signUrl(dummyClient, new GetObjectCommand({ Bucket: 'b', Key: 'k' }), {
                expiresIn: 123,
            });

            const pending = await pendingPromise;
            expect(pending.commandName).toBe('GetObjectCommand');
            expect(pending.options).toEqual({ expiresIn: 123 });

            pending.answer('https://captured');
            expect(await urlPromise).toBe('https://captured');
        });
    });
});

describe('presign calls record the signing client', () => {
    const ctx = usePresigner();
    const clientA = realClient({ accessKeyId: 'AKIDCLIENTA', secretAccessKey: 'secret-a' });
    const clientB = realClient({ accessKeyId: 'AKIDCLIENTB', secretAccessKey: 'secret-b' });

    it('a recorded call exposes the exact client instance', async () => {
        const { presigner } = ctx;
        const pendingPromise = presigner.probe.expect.intercept();
        const urlPromise = presigner.adapter.signUrl(clientA, new PutObjectCommand({ Bucket: 'b', Key: 'k' }), {
            expiresIn: 60,
        });

        const pending = await pendingPromise;
        expect(pending.client).toBe(clientA);
        expect(presigner.probe.calls).toHaveLength(1);
        expect(presigner.probe.calls[0].client).toBe(clientA);
        expect(pending.call.client).toBe(clientA);
        expect(Object.keys(pending)).toEqual(
            expect.arrayContaining(['commandName', 'commandInput', 'options', 'client']),
        );

        pending.answer('https://captured');
        await expect(urlPromise).resolves.toBe('https://captured');
    });

    it('two clients are recorded separately', async () => {
        const { presigner } = ctx;
        presigner.probe.always().answer('https://fake');

        await presigner.adapter.signUrl(clientA, new PutObjectCommand({ Bucket: 'b', Key: 'k' }));
        await presigner.adapter.signUrl(clientB, new PutObjectCommand({ Bucket: 'b', Key: 'k' }));

        expect(presigner.probe.calls).toHaveLength(2);
        expect(presigner.probe.calls[0].client).toBe(clientA);
        expect(presigner.probe.calls[1].client).toBe(clientB);
    });
});

describe('forward runs the real getSignedUrl', () => {
    const ctx = usePresigner();

    it('forward with fake static credentials returns a real presigned URL', async () => {
        const { presigner } = ctx;
        presigner.probe.always().forward();
        const client = realClient({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret', sessionToken: 'token-a' });

        const signed = await presigner.adapter.signUrl(
            client,
            new PutObjectCommand({ Bucket: 'test-bucket', Key: 'tenants/42/x.pdf' }),
            { expiresIn: 900 },
        );

        const url = new URL(signed);
        expect(`${url.host}${url.pathname}`).toContain('test-bucket');
        expect(url.pathname).toMatch(/\/tenants\/42\/x\.pdf$/);
        expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
        expect(url.searchParams.get('X-Amz-Credential')?.startsWith('AKIDEXAMPLE/')).toBe(true);
        expect(url.searchParams.get('X-Amz-Security-Token')).toBe('token-a');
    });

    it('no security token when the credentials carry none', async () => {
        const { presigner } = ctx;
        presigner.probe.always().forward();
        const client = realClient({ accessKeyId: 'AKIDNOTOKEN', secretAccessKey: 'secret' });

        const signed = await presigner.adapter.signUrl(client, new PutObjectCommand({ Bucket: 'b', Key: 'k' }), {
            expiresIn: 60,
        });

        expect(queryOf(signed).get('X-Amz-Signature')).toBeTruthy();
        expect(queryOf(signed).has('X-Amz-Security-Token')).toBe(false);
    });

    it('once().forward() and pending.forward() also sign for real', async () => {
        const { presigner } = ctx;
        const client = realClient({ accessKeyId: 'AKIDONCE', secretAccessKey: 'secret' });

        presigner.probe.command(PutObjectCommand).once().forward();
        const viaOnce = await presigner.adapter.signUrl(client, new PutObjectCommand({ Bucket: 'b', Key: 'one' }));

        const pendingPromise = presigner.probe.expect.intercept();
        const viaPendingPromise = presigner.adapter.signUrl(client, new PutObjectCommand({ Bucket: 'b', Key: 'two' }));
        const pending = await pendingPromise;
        pending.forward();
        const viaPending = await viaPendingPromise;

        expect(queryOf(viaOnce).get('X-Amz-Credential')?.startsWith('AKIDONCE/')).toBe(true);
        expect(queryOf(viaPending).get('X-Amz-Credential')?.startsWith('AKIDONCE/')).toBe(true);
    });

    it('drainAndForward signs every parked call', async () => {
        const { presigner } = ctx;
        const client = realClient({ accessKeyId: 'AKIDDRAIN', secretAccessKey: 'secret' });

        const first = presigner.adapter.signUrl(client, new PutObjectCommand({ Bucket: 'b', Key: 'one' }));
        const second = presigner.adapter.signUrl(client, new GetObjectCommand({ Bucket: 'b', Key: 'two' }));
        await presigner.probe.expect.atLeast(2);

        presigner.probe.drainAndForward();

        const urls = await Promise.all([first, second]);
        for (const signed of urls) {
            expect(queryOf(signed).get('X-Amz-Signature')).toBeTruthy();
            expect(queryOf(signed).get('X-Amz-Credential')?.startsWith('AKIDDRAIN/')).toBe(true);
        }
    });

    it('two clients produce two different credentials', async () => {
        const { presigner } = ctx;
        presigner.probe.always().forward();
        const clientA = realClient({ accessKeyId: 'AKIDCLIENTA', secretAccessKey: 'secret-a' });
        const clientB = realClient({ accessKeyId: 'AKIDCLIENTB', secretAccessKey: 'secret-b' });
        const command = (): PutObjectCommand => new PutObjectCommand({ Bucket: 'b', Key: 'k' });

        const urlA = await presigner.adapter.signUrl(clientA, command(), { expiresIn: 60 });
        const urlB = await presigner.adapter.signUrl(clientB, command(), { expiresIn: 60 });

        const credA = queryOf(urlA).get('X-Amz-Credential');
        const credB = queryOf(urlB).get('X-Amz-Credential');
        expect(credA).not.toBe(credB);
        expect(credA?.startsWith('AKIDCLIENTA/')).toBe(true);
        expect(credB?.startsWith('AKIDCLIENTB/')).toBe(true);
    });
});

describe('forward passes the SDK rejection through', () => {
    const ctx = usePresigner();

    it('a rejecting getSignedUrl rejects the probed call with the same error', async () => {
        const { presigner } = ctx;
        presigner.probe.always().forward();
        const boom = new Error('boom');
        const client = new S3Client({
            region: 'us-east-1',
            credentials: async () => {
                throw boom;
            },
        });

        const outcome = await presigner.adapter.signUrl(client, new PutObjectCommand({ Bucket: 'b', Key: 'k' })).then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
        );

        expect(outcome).toEqual({ error: boom });
        expect('error' in outcome ? outcome.error : undefined).toBe(boom);
    });
});

describe('forward is pass-through for headers and presigning options', () => {
    const ctx = usePresigner();
    const client = realClient(
        { accessKeyId: 'AKIDHEADERS', secretAccessKey: 'secret' },
        { requestChecksumCalculation: 'WHEN_REQUIRED' },
    );

    it('plain-header inputs are signed headers (pass-through)', async () => {
        const { presigner } = ctx;
        presigner.probe.always().forward();

        const signed = await presigner.adapter.signUrl(
            client,
            new PutObjectCommand({
                Bucket: 'b',
                Key: 'k',
                ContentType: 'application/pdf',
                ContentLength: 10,
                IfNoneMatch: '*',
            }),
            { expiresIn: 900, signableHeaders: new Set(['content-type']) },
        );

        expect(signedHeadersOf(signed)).toEqual(
            expect.arrayContaining(['content-type', 'content-length', 'if-none-match', 'host']),
        );
    });

    it('an x-amz-* input is hoisted to a signed query parameter by default (pass-through)', async () => {
        const { presigner } = ctx;
        presigner.probe.always().forward();

        const signed = await presigner.adapter.signUrl(
            client,
            new PutObjectCommand({ Bucket: 'b', Key: 'k', ChecksumCRC64NVME: 'AAAAAAAAAAA=' }),
            { expiresIn: 900 },
        );

        expect(queryOf(signed).get('x-amz-checksum-crc64nvme')).toBe('AAAAAAAAAAA=');
        expect(signedHeadersOf(signed)).not.toContain('x-amz-checksum-crc64nvme');
    });

    it('an x-amz-* input listed in unhoistableHeaders stays a signed header (pass-through)', async () => {
        const { presigner } = ctx;
        presigner.probe.always().forward();

        const signed = await presigner.adapter.signUrl(
            client,
            new PutObjectCommand({ Bucket: 'b', Key: 'k', ChecksumCRC64NVME: 'AAAAAAAAAAA=' }),
            { expiresIn: 900, unhoistableHeaders: new Set(['x-amz-checksum-crc64nvme']) },
        );

        expect(signedHeadersOf(signed)).toContain('x-amz-checksum-crc64nvme');
        expect(queryOf(signed).has('x-amz-checksum-crc64nvme')).toBe(false);
    });
});

describe('the default rule stays park', () => {
    const ctx = usePresigner();

    it('with no rule a call still parks', async () => {
        const { presigner } = ctx;
        const client = realClient({ accessKeyId: 'AKIDPARK', secretAccessKey: 'secret' });
        let settled = false;
        const urlPromise = presigner.adapter.signUrl(client, new PutObjectCommand({ Bucket: 'b', Key: 'k' })).then(
            (value) => {
                settled = true;
                return value;
            },
            (error: unknown) => {
                settled = true;
                throw error;
            },
        );

        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        expect(settled).toBe(false);

        const pending = await presigner.probe.expect.intercept();
        expect(pending.settled).toBe(false);
        expect(settled).toBe(false);

        pending.answer('https://released');
        await expect(urlPromise).resolves.toBe('https://released');
    });
});

describe('parsePresignedUrl on a forwarded URL', () => {
    const ctx = usePresigner();

    it('round-trips a URL produced by forward', async () => {
        const { presigner } = ctx;
        presigner.probe.always().forward();
        const client = new S3Client({
            region: 'eu-west-1',
            requestChecksumCalculation: 'WHEN_REQUIRED',
            credentials: { accessKeyId: 'AKIDROUNDTRIP', secretAccessKey: 'secret', sessionToken: 'token-rt' },
        });

        const signed = await presigner.adapter.signUrl(
            client,
            new PutObjectCommand({ Bucket: 'my-bucket', Key: 'tenants/42/x.pdf', ContentLength: 10 }),
            { expiresIn: 600 },
        );
        const parsed = parsePresignedUrl(signed);

        expect(parsed.bucket).toBe('my-bucket');
        expect(parsed.key).toBe('tenants/42/x.pdf');
        expect(parsed.expiresIn).toBe(600);
        expect(parsed.credential.accessKeyId).toBe('AKIDROUNDTRIP');
        expect(parsed.credential.region).toBe('eu-west-1');
        expect(parsed.credential.service).toBe('s3');
        expect(parsed.securityToken).toBe('token-rt');
        expect(parsed.signedHeaders).toEqual(signedHeadersOf(signed));
        expect(parsed.signedHeaders).toEqual(expect.arrayContaining(['content-length', 'host']));
    });
});

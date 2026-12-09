/**
 * Shared fixture for the GH-33 serveS3 suites
 * (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md).
 *
 * Scenario convention of the delta: unless a test says otherwise, the signing
 * client is a real `S3Client` with static credentials, `endpoint: endpoint.url`,
 * `forcePathStyle: true` and `requestChecksumCalculation: 'WHEN_REQUIRED'`, and
 * "a valid PUT / GET" is a URL it minted, used with exactly the headers it
 * signed. Signing is offline SigV4: no credential chain, no network.
 *
 * Not a test file (no `.test.ts`), so Vitest does not collect it.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect } from 'vitest';
import {
    S3Client,
    type $Command,
    type S3ClientResolvedConfig,
    type ServiceInputTypes,
    type ServiceOutputTypes,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createRig, type Clock, type CreateRigOptions, type Rig } from '@hochgi/test-kit';
import {
    createProbedS3Adapter,
    serveS3,
    type ProbedS3Adapter,
    type S3Endpoint,
    type ServeS3Options,
} from '@hochgi/test-kit-s3';

export const BUCKET = 'serve-s3-bucket';
export const REGION = 'us-east-1';
export const ACCESS_KEY_ID = 'AKIDSERVES3';
export const SECRET_ACCESS_KEY = 'serve-s3-secret';

/** The CRC check value input: every algorithm has a published vector for it. */
export const CHECK_BYTES = Buffer.from('123456789');
/** Same length as `CHECK_BYTES`, different content. */
export const OTHER_BYTES = Buffer.from('987654321');

/**
 * S3 header values (big-endian bytes, base64) of the published check values
 * for "123456789": CRC-32 0xCBF43926, CRC-32C 0xE3069283, CRC-64/NVME
 * 0xAE8B14860A799888. Constants, so the tests import no CRC implementation.
 */
export const CHECK_CRC32 = 'y/Q5Jg==';
export const CHECK_CRC32C = '4waSgw==';
export const CHECK_CRC64NVME = 'rosUhgp5mIg=';

export type SignOptions = NonNullable<Parameters<typeof getSignedUrl>[2]>;

/** Any S3 command, e.g. `new PutObjectCommand(...)`; generic, so `getSignedUrl` infers as it does at a direct call. */
export type SignCommand<I extends ServiceInputTypes, O extends ServiceOutputTypes> = $Command<
    I,
    O,
    S3ClientResolvedConfig,
    ServiceInputTypes,
    ServiceOutputTypes
>;

/** `getSignedUrl(client, command, { expiresIn: 300, ...options })` with the client bound. */
export type Signer = <I extends ServiceInputTypes, O extends ServiceOutputTypes>(
    command: SignCommand<I, O>,
    options?: SignOptions,
) => Promise<string>;

export interface SigningClientOptions {
    readonly region?: string;
    /** Leave `requestChecksumCalculation` at the SDK default (`WHEN_SUPPORTED`). */
    readonly sdkDefaultChecksums?: boolean;
}

/** A signing client per the scenario convention, aimed at `url`. */
export function signingClient(url: string, options: SigningClientOptions = {}): S3Client {
    const config = {
        region: options.region ?? REGION,
        credentials: { accessKeyId: ACCESS_KEY_ID, secretAccessKey: SECRET_ACCESS_KEY },
        endpoint: url,
        forcePathStyle: true,
    };
    if (options.sdkDefaultChecksums === true) {
        return new S3Client(config);
    }
    return new S3Client({ ...config, requestChecksumCalculation: 'WHEN_REQUIRED' });
}

export interface StartServeS3Options {
    readonly rig?: CreateRigOptions;
    readonly clock?: Clock;
    readonly port?: number;
    readonly onObjectCreated?: ServeS3Options['onObjectCreated'];
    /** Replaces the lookup in `secrets` (which is then unused), e.g. with a callback that throws. */
    readonly credentials?: ServeS3Options['credentials'];
    /** Region of the fixture's signing client (and so of the credential scope). */
    readonly region?: string;
}

export interface ServeS3Fixture {
    readonly rig: Rig;
    readonly s3: ProbedS3Adapter;
    readonly endpoint: S3Endpoint;
    /** What `credentials` answers. Delete or replace entries to model unknown keys and wrong secrets. */
    readonly secrets: Map<string, string>;
    /** The fixture's signing client. */
    readonly client: S3Client;
    readonly sign: Signer;
}

/** Only the options a test set reach `serveS3`, so an omitted one exercises its default. */
function serveOptionsFrom(options: StartServeS3Options): Partial<ServeS3Options> {
    return {
        ...(options.clock !== undefined ? { clock: options.clock } : {}),
        ...(options.port !== undefined ? { port: options.port } : {}),
        ...(options.onObjectCreated !== undefined ? { onObjectCreated: options.onObjectCreated } : {}),
        ...(options.credentials !== undefined ? { credentials: options.credentials } : {}),
    };
}

/**
 * A fresh rig with a probed S3 adapter on `BUCKET` and an attached endpoint.
 * Closes the rig itself when `serveS3` rejects, so a red run leaks nothing.
 */
export async function startServeS3(options: StartServeS3Options = {}): Promise<ServeS3Fixture> {
    const rig = createRig(options.rig);
    try {
        const s3 = rig.attach(createProbedS3Adapter({ harness: rig, bucket: BUCKET }));
        const secrets = new Map([[ACCESS_KEY_ID, SECRET_ACCESS_KEY]]);
        const endpoint = await rig.attach(
            serveS3({ harness: rig, s3, credentials: (id) => secrets.get(id), ...serveOptionsFrom(options) }),
        );
        const client = signingClient(endpoint.url, { region: options.region });
        const sign: Signer = (command, signOptions) =>
            getSignedUrl(client, command, { expiresIn: 300, ...signOptions });
        return { rig, s3, endpoint, secrets, client, sign };
    } catch (error) {
        await rig.close();
        throw error;
    }
}

/** Runs `body` against a fresh fixture and closes its rig in `finally`. */
export async function withServeS3(
    options: StartServeS3Options,
    body: (fixture: ServeS3Fixture) => Promise<void>,
): Promise<void> {
    const fixture = await startServeS3(options);
    try {
        await body(fixture);
    } finally {
        await fixture.rig.close();
    }
}

/** Registers a fresh fixture per test (beforeEach) and closes its rig (afterEach). */
export function useServeS3(options: StartServeS3Options = {}): { readonly current: ServeS3Fixture } {
    let fixture: ServeS3Fixture | undefined;
    beforeEach(async () => {
        fixture = await startServeS3(options);
    });
    afterEach(async () => {
        await fixture?.rig.close();
        fixture = undefined;
    });
    return {
        get current(): ServeS3Fixture {
            if (fixture === undefined) throw new Error('serveS3 fixture used outside a test');
            return fixture;
        },
    };
}

// ── HTTP helpers ───────────────────────────────────────────────────────────

/** `"<md5 hex>"`, the ETag S3 gives a non-multipart object. */
export function md5Etag(bytes: Uint8Array): string {
    return `"${createHash('md5').update(bytes).digest('hex')}"`;
}

/** The `Content-MD5` header value: base64 of the 16 MD5 bytes. */
export function md5Base64(bytes: Uint8Array): string {
    return createHash('md5').update(bytes).digest('base64');
}

export function sha256Base64(bytes: Uint8Array): string {
    return createHash('sha256').update(bytes).digest('base64');
}

export function sha1Base64(bytes: Uint8Array): string {
    return createHash('sha1').update(bytes).digest('base64');
}

/** A fully read HTTP response, so a failed assertion can print the body. */
export interface HttpResult {
    readonly status: number;
    readonly headers: Headers;
    readonly body: Buffer;
    readonly text: string;
}

export async function request(url: string, init?: RequestInit): Promise<HttpResult> {
    const response = await fetch(url, init);
    const body = Buffer.from(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, body, text: body.toString('utf8') };
}

/** PUTs `body` to a presigned URL with exactly `headers` (fetch adds no `Content-Type` for bytes). */
export function put(url: string, body: Uint8Array, headers: Record<string, string> = {}): Promise<HttpResult> {
    return request(url, { method: 'PUT', body, headers });
}

/** Asserts the status, showing the response body when it differs. */
export function expectStatus(result: HttpResult, status: number): void {
    expect(result.status, `response body: ${result.text}`).toBe(status);
}

const S3_ERROR_XML =
    /^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<Error><Code>[^<]+<\/Code><Message>[^<]*<\/Message>.*<\/Error>\s*$/s;

/**
 * Asserts an S3 error response: the status, `<Code>`, `Content-Type:
 * application/xml` and the XML error body shape. Returns the body text.
 */
export function expectS3Error(result: HttpResult, status: number, code: string): string {
    expect({ status: result.status, text: result.text }).toMatchObject({
        status,
        text: expect.stringContaining(`<Code>${code}</Code>`),
    });
    expect(result.headers.get('content-type')).toBe('application/xml');
    expect(result.text).toMatch(S3_ERROR_XML);
    return result.text;
}

/** Number of listening TCP servers in this process. */
export function listeningServers(): number {
    return process.getActiveResourcesInfo().filter((resource) => resource === 'TCPServerWrap').length;
}

/** Rejects when `promise` has not settled within `ms` (real timers), so a hang fails fast and says what hung. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} did not settle within ${ms} ms`)), ms);
    });
    try {
        return await Promise.race([promise, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

/** Tracks whether `promise` has settled, without leaving a rejection unhandled. */
export function track(promise: Promise<unknown>): { readonly settled: boolean } {
    const state = { settled: false };
    const settle = (): void => {
        state.settled = true;
    };
    promise.then(settle, settle);
    return state;
}

export function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Bound (real timers) for a `fetch` that a red endpoint may never answer, so the test fails fast. */
export const HANG_BOUND_MS = 2_000;

export interface UnhandledRejections {
    /** Waits a macrotask (so a late rejection is reported), then asserts none was. */
    expectNone(): Promise<void>;
    /**
     * Runs `run`, then `expectNone()` even when `run` failed: a request that
     * hangs or breaks usually does so because of the rejection, so that is
     * what a red test reports.
     */
    during<T>(run: () => Promise<T>): Promise<T>;
}

/**
 * Records every `unhandledRejection` reported while a test runs: the
 * listener is added in beforeEach and removed in afterEach. The listener
 * hides rejections from Vitest's own report, so afterEach fails the test on
 * any that no `expectNone()` took.
 */
export function useUnhandledRejections(): UnhandledRejections {
    const reasons: unknown[] = [];
    const record = (reason: unknown): void => {
        reasons.push(reason);
    };
    const expectNoneSoFar = (): void => {
        expect(reasons.splice(0).map(String), 'unhandled rejections during the test').toEqual([]);
    };
    const expectNone = async (): Promise<void> => {
        await delay(20);
        expectNoneSoFar();
    };
    beforeEach(() => {
        reasons.length = 0;
        process.on('unhandledRejection', record);
    });
    afterEach(() => {
        process.off('unhandledRejection', record);
        expectNoneSoFar();
    });
    return {
        expectNone,
        async during(run) {
            try {
                return await run();
            } finally {
                await expectNone();
            }
        },
    };
}

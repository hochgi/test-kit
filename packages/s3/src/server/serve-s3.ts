/**
 * `serveS3`: a loopback HTTP endpoint that serves presigned S3 URLs over a
 * probed S3 adapter. Each request is checked as S3 checks it (SigV4 query
 * auth, expiry on the injected clock, body length, checksums) and, when
 * admitted, becomes one `s3.adapter.send(command)`, so the probe's rules,
 * expectations and `calls` apply to HTTP callers.
 *
 * Opt-in: nothing listens until a test calls `serveS3`.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Clock, ProbedResource, Rig } from '@hochgi/test-kit';
import type { ProbedS3Adapter } from '../s3-client/factory.js';
import type { S3ObjectCreatedEvent } from './object-created.js';
import { serveObject, type ObjectService } from './object-requests.js';
import { admitRequest, type AdmissionPolicy } from './request-checks.js';
import { rawIncompleteBodyResponse, writeS3Error } from './s3-errors.js';

export type { S3ObjectCreatedEvent } from './object-created.js';

export interface ServeS3Options {
    readonly harness: Rig;
    readonly s3: ProbedS3Adapter;
    /** Secret access key for an access key id; undefined → 403 InvalidAccessKeyId. */
    readonly credentials: (accessKeyId: string) => string | undefined;
    /** Defaults to harness.clock. */
    readonly clock?: Clock;
    /** Defaults to 0 (a free port). */
    readonly port?: number;
    readonly onObjectCreated?: (event: S3ObjectCreatedEvent) => void | Promise<void>;
}

export interface S3Endpoint extends ProbedResource {
    /** `http://127.0.0.1:<port>`, no trailing slash. */
    readonly url: string;
    /** No-op: the S3 adapter owns the store. */
    reset(): Promise<void>;
    close(): Promise<void>;
}

const HOST = '127.0.0.1';

/** Everything a request needs, plus the sockets whose admitted request is still reading its body. */
interface Endpoint {
    readonly policy: AdmissionPolicy;
    readonly service: ObjectService;
    readonly readingBody: Set<Duplex>;
}

/**
 * Starts a loopback S3 endpoint over `options.s3`; resolves once it listens
 * on 127.0.0.1. Registration with the rig is the caller's:
 * `await rig.attach(serveS3({ ... }))`.
 */
export async function serveS3(options: ServeS3Options): Promise<S3Endpoint> {
    const clock = options.clock ?? options.harness.clock;
    const endpoint: Endpoint = {
        policy: { bucket: options.s3.bucket, credentials: options.credentials, clock },
        service: { s3: options.s3, clock, onObjectCreated: options.onObjectCreated },
        readingBody: new Set(),
    };
    const server = createServer((req, res) => void handleRequest(endpoint, req, res));
    server.on('clientError', (_error: Error, socket: Duplex) => answerClientError(endpoint, socket));
    await listen(server, options.port ?? 0);
    // Listening on a TCP host and port, so the address is an AddressInfo (never a pipe name or null).
    const { port } = server.address() as AddressInfo;
    let closed: Promise<void> | undefined;
    return {
        url: `http://${HOST}:${port}`,
        async reset() {},
        close() {
            closed ??= closeServer(server);
            return closed;
        },
    };
}

/** Checks 1–10, the body (check 11 is the clientError path), then the object command. */
async function handleRequest(endpoint: Endpoint, req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
        const request = admitRequest(req, endpoint.policy);
        const body = await readBody(endpoint, req);
        if (body === undefined) return;
        await serveObject(endpoint.service, request, body, res);
    } catch (error) {
        writeS3Error(res, req.method, error);
    }
}

/**
 * The request body, or `undefined` when it ended early. Node frames a body
 * by `Content-Length`, so one that completes has exactly that many bytes; a
 * shorter one surfaces as a `clientError` on the socket, answered there.
 */
async function readBody(endpoint: Endpoint, req: IncomingMessage): Promise<Buffer | undefined> {
    endpoint.readingBody.add(req.socket);
    try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        return Buffer.concat(chunks);
    } catch {
        return undefined;
    } finally {
        endpoint.readingBody.delete(req.socket);
    }
}

/** Check 11 for a body cut short; any other malformed request just loses its socket. */
function answerClientError(endpoint: Endpoint, socket: Duplex): void {
    if (endpoint.readingBody.has(socket)) {
        socket.end(rawIncompleteBodyResponse());
        return;
    }
    socket.destroy();
}

function listen(server: Server, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, HOST, () => {
            server.off('error', reject);
            resolve();
        });
    });
}

/**
 * Stops listening and destroys every socket, idle keep-alive ones and ones
 * held by a parked call alike. The listening handle is unref'd first: libuv
 * releases it a loop turn after `uv_close` (which has already closed the
 * port), and a closed endpoint must not still count as an active listener.
 */
function closeServer(server: Server): Promise<void> {
    return new Promise((resolve) => {
        server.unref();
        server.close(() => resolve());
        server.closeAllConnections();
    });
}

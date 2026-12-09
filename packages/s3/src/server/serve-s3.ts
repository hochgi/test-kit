/**
 * `serveS3`: a loopback HTTP endpoint that serves presigned S3 URLs over a
 * probed S3 adapter. Each request goes through the delta's checks (SigV4
 * query auth, expiry on the injected clock, body framing and length,
 * digests) and, when admitted, becomes one `s3.adapter.send(command)`, so
 * the probe's rules, expectations and `calls` apply to HTTP callers.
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

/** Everything a request needs, plus the sockets whose admitted PUT is still reading its body. */
interface Endpoint {
    readonly policy: AdmissionPolicy;
    readonly service: ObjectService;
    readonly readingPutBody: Set<Duplex>;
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
        readingPutBody: new Set(),
    };
    const server = createServer((req, res) => void handleRequest(endpoint, req, res));
    server.on('clientError', (error: Error, socket: Duplex) => answerClientError(endpoint, error, socket));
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

/** Never rejects: any failure is answered as an S3 error, or ends in a destroyed response. */
async function handleRequest(endpoint: Endpoint, req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
        await serveRequest(endpoint, req, res);
    } catch (error) {
        answerFailure(res, req.method, error);
    }
}

/** Checks 1–12, the body (check 13 is the clientError path), then checks 14–15 and the object command. */
async function serveRequest(endpoint: Endpoint, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const request = admitRequest(req, endpoint.policy);
    const body = await readBody(endpoint, req);
    if (body === undefined) return;
    await serveObject(endpoint.service, request, body, res);
}

/**
 * The S3 error for `error` while the response has sent nothing; once its
 * headers are out, or when writing the error fails too, the socket is
 * destroyed, so the caller sees the response end either way.
 */
function answerFailure(res: ServerResponse, method: string | undefined, error: unknown): void {
    if (res.headersSent) {
        res.destroy();
        return;
    }
    try {
        writeS3Error(res, method, error);
    } catch {
        res.destroy();
    }
}

/**
 * The request body, or `undefined` when it ended early. Node frames a body
 * by `Content-Length`, so one that completes has exactly that many bytes; a
 * shorter one surfaces as a `clientError` on the socket, answered there (as
 * check 13 only for a PUT, whose socket is in `readingPutBody` meanwhile).
 */
async function readBody(endpoint: Endpoint, req: IncomingMessage): Promise<Buffer | undefined> {
    if (req.method === 'PUT') endpoint.readingPutBody.add(req.socket);
    try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        return Buffer.concat(chunks);
    } catch {
        return undefined;
    } finally {
        endpoint.readingPutBody.delete(req.socket);
    }
}

/**
 * The answers to a request Node's parser cannot read: 431 for oversized
 * headers, 400 for any other parse error (Node's default `clientError`
 * handling would answer 408 for a request timeout, 413 for a chunk-extension
 * overflow).
 */
const HEADER_OVERFLOW_RESPONSE = 'HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n';
const BAD_REQUEST_RESPONSE = 'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n';

/**
 * Check 13 for a PUT body cut short; any other request Node cannot parse
 * (a GET body cut short or malformed included) gets 431 for oversized
 * headers, else 400. Either way the socket is closed once the answer is
 * flushed (at once if it can no longer be written).
 */
function answerClientError(endpoint: Endpoint, error: Error, socket: Duplex): void {
    if (!socket.writable) {
        socket.destroy();
        return;
    }
    socket.end(clientErrorResponse(endpoint, error, socket), () => socket.destroy());
}

/** `HPE_INVALID_EOF_STATE` is llhttp's code for a connection that ended mid-body. */
function clientErrorResponse(endpoint: Endpoint, error: Error, socket: Duplex): string {
    const code = 'code' in error ? error.code : undefined;
    if (code === 'HPE_INVALID_EOF_STATE' && endpoint.readingPutBody.has(socket)) return rawIncompleteBodyResponse();
    return code === 'HPE_HEADER_OVERFLOW' ? HEADER_OVERFLOW_RESPONSE : BAD_REQUEST_RESPONSE;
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

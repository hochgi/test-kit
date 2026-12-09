/**
 * An admitted `serveS3` request as exactly one command on the probed S3
 * adapter, and the HTTP response from its resolution. A rejection propagates
 * to the caller as its `S3ErrorAnswer`, which the caller writes.
 */
import { createHash } from 'node:crypto';
import type { OutgoingHttpHeaders, ServerResponse } from 'node:http';
import {
    GetObjectCommand,
    HeadObjectCommand,
    PutObjectCommand,
    type GetObjectCommandInput,
    type PutObjectCommandInput,
} from '@aws-sdk/client-s3';
import type { Clock } from '@hochgi/test-kit';
import type { ProbedS3Adapter } from '../s3-client/factory.js';
import { verifyDigests } from './checksums.js';
import { objectCreatedEvent, reportObjectCreated, type S3ObjectCreatedEvent } from './object-created.js';
import type { AdmittedRequest } from './request-checks.js';
import { responseBodyBytes } from './response-body.js';
import { isRecord, rejectionAnswer } from './s3-errors.js';

export interface ObjectService {
    readonly s3: ProbedS3Adapter;
    readonly clock: Clock;
    readonly onObjectCreated?: (event: S3ObjectCreatedEvent) => void | Promise<void>;
}

/** `response-*` query parameter → the response header it sets on GET and HEAD. */
const RESPONSE_OVERRIDES: ReadonlyArray<readonly [param: string, header: string]> = [
    ['response-content-type', 'Content-Type'],
    ['response-content-disposition', 'Content-Disposition'],
    ['response-content-language', 'Content-Language'],
    ['response-content-encoding', 'Content-Encoding'],
    ['response-cache-control', 'Cache-Control'],
    ['response-expires', 'Expires'],
];

const META_PREFIX = 'x-amz-meta-';

export async function serveObject(
    service: ObjectService,
    request: AdmittedRequest,
    body: Buffer,
    res: ServerResponse,
): Promise<void> {
    if (request.method === 'PUT') {
        await putObject(service, request, body, res);
    } else {
        await readObject(service, request, res);
    }
}

/**
 * Checks 14 and 15, then `PutObjectCommand`. A 200 reports
 * `onObjectCreated` after its headers are set (so one Node cannot write
 * answers 500 and reports nothing) and before anything is sent: `writeHead`
 * sends nothing until `end()`.
 */
async function putObject(
    service: ObjectService,
    request: AdmittedRequest,
    body: Buffer,
    res: ServerResponse,
): Promise<void> {
    verifyDigests(body, request.headers, request.query);
    const command = new PutObjectCommand(putInput(request, body));
    const result = await settle(() => service.s3.adapter.send(command));
    const etag = stringField(result, 'ETag') ?? `"${createHash('md5').update(body).digest('hex')}"`;
    res.writeHead(200, { ETag: etag, 'Content-Length': 0 });
    if (service.onObjectCreated !== undefined) {
        const { region, bucket, key } = request;
        const event = objectCreatedEvent({ region, bucket, key, size: body.length, etag, at: service.clock.now() });
        reportObjectCreated(service.onObjectCreated, event);
    }
    res.end();
}

/** `GetObjectCommand` / `HeadObjectCommand`; HEAD answers GET's headers without the body. */
async function readObject(service: ObjectService, request: AdmittedRequest, res: ServerResponse): Promise<void> {
    const input = readInput(request);
    const { adapter } = service.s3;
    if (request.method === 'HEAD') {
        const command = new HeadObjectCommand(input);
        const result = await settle(() => adapter.send(command));
        const length = numberField(result, 'ContentLength') ?? 0;
        res.writeHead(200, { ...objectHeaders(result, request.query), 'Content-Length': length }).end();
        return;
    }
    const command = new GetObjectCommand(input);
    const result = await settle(() => adapter.send(command));
    const bytes = await responseBodyBytes(field(result, 'Body'));
    res.writeHead(200, { ...objectHeaders(result, request.query), 'Content-Length': bytes.length }).end(bytes);
}

/** The call's result, or its failure (a throw or a rejection) as the S3 answer for it. */
async function settle(call: () => Promise<unknown>): Promise<unknown> {
    try {
        return await call();
    } catch (error) {
        throw rejectionAnswer(error);
    }
}

function putInput(request: AdmittedRequest, body: Buffer): PutObjectCommandInput {
    const { headers } = request;
    return {
        Bucket: request.bucket,
        Key: request.key,
        Body: body,
        ContentLength: body.length,
        ...optional('ContentType', headers['content-type']),
        ...optional('Metadata', requestMetadata(request)),
        ...optional('IfMatch', headers['if-match']),
        ...optional('IfNoneMatch', headers['if-none-match']),
    };
}

function readInput(request: AdmittedRequest): GetObjectCommandInput {
    const { headers } = request;
    const param = (name: string): string | undefined => request.query.get(name) ?? undefined;
    const expires = param('response-expires');
    return {
        Bucket: request.bucket,
        Key: request.key,
        ...optional('IfMatch', headers['if-match']),
        ...optional('IfNoneMatch', headers['if-none-match']),
        ...optional('ResponseContentType', param('response-content-type')),
        ...optional('ResponseContentDisposition', param('response-content-disposition')),
        ...optional('ResponseContentLanguage', param('response-content-language')),
        ...optional('ResponseContentEncoding', param('response-content-encoding')),
        ...optional('ResponseCacheControl', param('response-cache-control')),
        ...optional('ResponseExpires', expires === undefined ? undefined : new Date(expires)),
    };
}

/** `x-amz-meta-*` from the headers and the (hoisted) query; `undefined` when there is none. */
function requestMetadata(request: AdmittedRequest): Record<string, string> | undefined {
    const fromHeaders = Object.entries(request.headers).map(([name, value]) => [name, String(value)] as const);
    const fromQuery = [...request.query].map(([name, value]) => [name.toLowerCase(), value] as const);
    const entries = [...fromHeaders, ...fromQuery]
        .filter(([name]) => name.startsWith(META_PREFIX))
        .map(([name, value]) => [name.slice(META_PREFIX.length), value] as const);
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** GET / HEAD headers from the result, then the `response-*` overrides on top. */
function objectHeaders(result: unknown, query: URLSearchParams): OutgoingHttpHeaders {
    const headers: OutgoingHttpHeaders = {
        'Content-Type': stringField(result, 'ContentType') ?? 'binary/octet-stream',
        ...optional('ETag', stringField(result, 'ETag')),
        ...optional('Last-Modified', httpDate(field(result, 'LastModified'))),
        ...metadataHeaders(field(result, 'Metadata')),
    };
    for (const [param, header] of RESPONSE_OVERRIDES) {
        const value = query.get(param);
        if (value !== null) headers[header] = value;
    }
    return headers;
}

function metadataHeaders(metadata: unknown): OutgoingHttpHeaders {
    const entries = Object.entries(isRecord(metadata) ? metadata : {});
    return Object.fromEntries(entries.map(([name, value]) => [`${META_PREFIX}${name}`, String(value)]));
}

function httpDate(value: unknown): string | undefined {
    return value instanceof Date ? value.toUTCString() : undefined;
}

/** `{ [key]: value }`, or `{}` when `value` is undefined, so absent inputs stay absent. */
function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
    const out: { [P in K]?: V } = {};
    if (value !== undefined) out[key] = value;
    return out;
}

function field(result: unknown, name: string): unknown {
    return isRecord(result) ? result[name] : undefined;
}

function stringField(result: unknown, name: string): string | undefined {
    const value = field(result, name);
    return typeof value === 'string' ? value : undefined;
}

function numberField(result: unknown, name: string): number | undefined {
    const value = field(result, name);
    return typeof value === 'number' ? value : undefined;
}

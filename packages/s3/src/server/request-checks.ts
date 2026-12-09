/**
 * Checks 1–12 of `serveS3`, in the delta's order: everything decided from
 * the request line and headers, before the body is read. Each failure throws
 * the S3 refusal for it; a request that passes becomes an `AdmittedRequest`.
 */
import type { IncomingMessage } from 'node:http';
import type { Clock } from '@hochgi/test-kit';
import { s3Refusal } from './s3-errors.js';
import { readPresignAuth, signatureMatches, type PresignAuth, type SignedRequest } from './sigv4-query.js';

export type ServedMethod = 'GET' | 'HEAD' | 'PUT';

export interface AdmittedRequest {
    readonly method: ServedMethod;
    readonly bucket: string;
    /** Percent-decoded. */
    readonly key: string;
    /** The region of the URL's credential scope. */
    readonly region: string;
    readonly query: URLSearchParams;
    readonly headers: IncomingMessage['headers'];
}

export interface AdmissionPolicy {
    readonly bucket: string;
    readonly credentials: (accessKeyId: string) => string | undefined;
    readonly clock: Clock;
}

const SERVED_METHODS: readonly ServedMethod[] = ['GET', 'HEAD', 'PUT'];

export function admitRequest(req: IncomingMessage, policy: AdmissionPolicy): AdmittedRequest {
    if (req.headers.authorization !== undefined) {
        throw s3Refusal(501, 'NotImplemented', 'Header SigV4 authentication is not served: use a presigned URL.');
    }
    const signed = signedRequest(req);
    const auth = readPresignAuth(signed.query);
    authenticate(signed, auth, policy.credentials(auth.accessKeyId));
    refuseUnsignedAmzHeaders(signed, auth);
    if (policy.clock.now() > auth.expiresAt) {
        throw s3Refusal(403, 'AccessDenied', 'Request has expired');
    }
    const method = servedMethod(signed.method);
    const { bucket, key } = objectPath(signed.rawPath);
    if (bucket !== policy.bucket) {
        throw s3Refusal(404, 'NoSuchBucket', `The specified bucket does not exist (${bucket}).`);
    }
    if (method === 'PUT') requireFramedBody(req.headers);
    return { method, bucket, key, region: auth.region, query: signed.query, headers: req.headers };
}

function signedRequest(req: IncomingMessage): SignedRequest {
    // Both are always set on a server-side request; '' fails closed (signature, then path).
    const target = req.url ?? '';
    const queryAt = target.indexOf('?');
    return {
        method: req.method ?? '',
        rawPath: queryAt < 0 ? target : target.slice(0, queryAt),
        query: new URLSearchParams(queryAt < 0 ? '' : target.slice(queryAt + 1)),
        headers: req.headers,
    };
}

/** Checks 4 and 5. */
function authenticate(signed: SignedRequest, auth: PresignAuth, secret: string | undefined): void {
    if (secret === undefined) {
        throw s3Refusal(403, 'InvalidAccessKeyId', 'The AWS Access Key Id you provided does not exist in our records.');
    }
    if (!signatureMatches(signed, auth, secret)) {
        throw s3Refusal(
            403,
            'SignatureDoesNotMatch',
            'The request signature we calculated does not match the signature you provided.',
        );
    }
}

/** Check 6. */
function refuseUnsignedAmzHeaders(signed: SignedRequest, auth: PresignAuth): void {
    const signedNames = new Set(auth.signedHeaders.toLowerCase().split(';'));
    const unsigned = Object.keys(signed.headers).filter((name) => name.startsWith('x-amz-') && !signedNames.has(name));
    if (unsigned.length > 0) {
        throw s3Refusal(
            403,
            'AccessDenied',
            `There were headers present in the request which were not signed: ${unsigned.join(', ')}`,
        );
    }
}

/** Check 8. */
function servedMethod(method: string): ServedMethod {
    const served = SERVED_METHODS.find((candidate) => candidate === method);
    if (served === undefined) {
        throw s3Refusal(
            405,
            'MethodNotAllowed',
            `The specified method is not allowed against this resource (${method}).`,
        );
    }
    return served;
}

/** Check 9: `/<bucket>/<key>` with a non-empty key. */
function objectPath(rawPath: string): { readonly bucket: string; readonly key: string } {
    const [, rawBucket = '', ...keySegments] = rawPath.split('/');
    const key = decodeURIComponent(keySegments.join('/'));
    if (key === '') {
        throw s3Refusal(501, 'NotImplemented', 'Bucket-level operations are not served: the path needs a key.');
    }
    return { bucket: decodeURIComponent(rawBucket), key };
}

/** Checks 11 and 12: a PUT body framed by `Content-Length`, not chunked. */
function requireFramedBody(headers: IncomingMessage['headers']): void {
    if (headers['transfer-encoding'] !== undefined) {
        throw s3Refusal(501, 'NotImplemented', 'A header you provided implies functionality that is not implemented');
    }
    if (headers['content-length'] === undefined) {
        throw s3Refusal(411, 'MissingContentLength', 'You must provide the Content-Length HTTP header.');
    }
}

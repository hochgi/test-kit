/**
 * SigV4 query-string (presigned URL) authentication, as S3 verifies it: the
 * signature is re-derived from the request and compared in constant time.
 * Pure: no I/O, no clock.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { s3Refusal } from './s3-errors.js';

const ALGORITHM = 'AWS4-HMAC-SHA256';
const AMZ_DATE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

/** The SigV4 parameters of a presigned URL that passed the well-formedness check. */
export interface PresignAuth {
    readonly accessKeyId: string;
    /** `<yyyymmdd>/<region>/<service>/aws4_request`. */
    readonly scope: readonly string[];
    readonly region: string;
    /** Raw `X-Amz-Date`. */
    readonly amzDate: string;
    /** `X-Amz-Date` + `X-Amz-Expires`, in epoch milliseconds. */
    readonly expiresAt: number;
    /** `X-Amz-SignedHeaders` as sent. */
    readonly signedHeaders: string;
    readonly signature: string;
}

/** What the signature covers, besides the query. */
export interface SignedRequest {
    readonly method: string;
    /** The path exactly as sent (S3 does not re-encode it for signing). */
    readonly rawPath: string;
    readonly query: URLSearchParams;
    readonly headers: IncomingHttpHeaders;
}

type AuthRule = readonly [holds: (query: URLSearchParams) => boolean, message: string];

const WELL_FORMED: readonly AuthRule[] = [
    [(query) => query.get('X-Amz-Algorithm') === ALGORITHM, `X-Amz-Algorithm only supports "${ALGORITHM}"`],
    [
        (query) => param(query, 'X-Amz-Credential').split('/').length === 5,
        'X-Amz-Credential must be <access key id>/<yyyymmdd>/<region>/<service>/aws4_request',
    ],
    [(query) => AMZ_DATE.test(param(query, 'X-Amz-Date')), 'X-Amz-Date must be yyyyMMddTHHmmssZ'],
    [(query) => /^\d+$/.test(param(query, 'X-Amz-Expires')), 'X-Amz-Expires must be a non-negative integer'],
    [(query) => query.has('X-Amz-SignedHeaders'), 'X-Amz-SignedHeaders is required'],
    [(query) => query.has('X-Amz-Signature'), 'X-Amz-Signature is required'],
];

/** Checks 2 and 3: a presigned request at all, then well-formed SigV4 parameters. */
export function readPresignAuth(query: URLSearchParams): PresignAuth {
    if (!query.has('X-Amz-Algorithm') && !query.has('X-Amz-Signature')) {
        throw s3Refusal(403, 'AccessDenied', 'Anonymous requests are not served: use a presigned URL.');
    }
    const broken = WELL_FORMED.find(([holds]) => !holds(query));
    if (broken !== undefined) {
        throw s3Refusal(400, 'AuthorizationQueryParametersError', broken[1]);
    }
    const [accessKeyId, ...scope] = param(query, 'X-Amz-Credential').split('/');
    const amzDate = param(query, 'X-Amz-Date');
    const signedAt = Date.parse(amzDate.replace(AMZ_DATE, '$1-$2-$3T$4:$5:$6Z'));
    return {
        accessKeyId,
        scope,
        region: scope[1],
        amzDate,
        expiresAt: signedAt + Number(param(query, 'X-Amz-Expires')) * 1000,
        signedHeaders: param(query, 'X-Amz-SignedHeaders'),
        signature: param(query, 'X-Amz-Signature'),
    };
}

/** A query parameter, `''` when absent (so the format rules above fail on it). */
function param(query: URLSearchParams, name: string): string {
    return query.get(name) ?? '';
}

/** Check 5: the signature the secret gives this request equals `X-Amz-Signature`. */
export function signatureMatches(request: SignedRequest, auth: PresignAuth, secret: string): boolean {
    const expected = Buffer.from(deriveSignature(request, auth, secret));
    const given = Buffer.from(auth.signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
}

function deriveSignature(request: SignedRequest, auth: PresignAuth, secret: string): string {
    const stringToSign = [ALGORITHM, auth.amzDate, auth.scope.join('/'), sha256Hex(canonicalRequest(request, auth))];
    const signingKey = auth.scope.reduce<Buffer | string>((key, part) => hmac(key, part), `AWS4${secret}`);
    return createHmac('sha256', signingKey).update(stringToSign.join('\n')).digest('hex');
}

function canonicalRequest(request: SignedRequest, auth: PresignAuth): string {
    const headerLines = auth.signedHeaders
        .split(';')
        .map((name) => `${name}:${canonicalHeaderValue(request.headers[name.toLowerCase()])}`);
    return [
        request.method,
        request.rawPath,
        canonicalQuery(request.query),
        `${headerLines.join('\n')}\n`,
        auth.signedHeaders,
        'UNSIGNED-PAYLOAD',
    ].join('\n');
}

/** Every parameter but the signature, RFC 3986-encoded, sorted by key, then value. */
function canonicalQuery(query: URLSearchParams): string {
    return [...query]
        .filter(([key]) => key.toLowerCase() !== 'x-amz-signature')
        .map(([key, value]) => [escapeUri(key), escapeUri(value)] as const)
        .sort(([keyA, valueA], [keyB, valueB]) => compareStrings(keyA, keyB) || compareStrings(valueA, valueB))
        .map(([key, value]) => `${key}=${value}`)
        .join('&');
}

/** Trimmed, inner whitespace runs collapsed; an absent header signs as empty. */
function canonicalHeaderValue(value: string | string[] | undefined): string {
    return String(value ?? '')
        .trim()
        .replace(/\s+/g, ' ');
}

/** `encodeURIComponent` plus the four characters RFC 3986 reserves that it leaves alone. */
function escapeUri(text: string): string {
    return encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function compareStrings(a: string, b: string): number {
    if (a === b) return 0;
    return a < b ? -1 : 1;
}

function hmac(key: Buffer | string, data: string): Buffer {
    return createHmac('sha256', key).update(data).digest();
}

function sha256Hex(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

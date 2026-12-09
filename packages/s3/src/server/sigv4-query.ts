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

/** The seven SigV4 query parameters, lowercased: the canonical query drops `x-amz-signature` whatever its case. */
const SIGV4_PARAMS: ReadonlySet<string> = new Set([
    'x-amz-algorithm',
    'x-amz-credential',
    'x-amz-date',
    'x-amz-expires',
    'x-amz-signedheaders',
    'x-amz-signature',
    'x-amz-security-token',
]);

const WELL_FORMED: readonly AuthRule[] = [
    [(query) => !repeatsSigV4Param(query), 'Each SigV4 query parameter may appear only once'],
    [(query) => query.get('X-Amz-Algorithm') === ALGORITHM, `X-Amz-Algorithm only supports "${ALGORITHM}"`],
    [
        (query) => credential(query).length === 5,
        'X-Amz-Credential must be <access key id>/<yyyymmdd>/<region>/<service>/aws4_request',
    ],
    [(query) => credential(query)[3] === 's3', 'X-Amz-Credential must be scoped to the s3 service'],
    [(query) => AMZ_DATE.test(param(query, 'X-Amz-Date')), 'X-Amz-Date must be yyyyMMddTHHmmssZ'],
    [
        (query) => credential(query)[1] === param(query, 'X-Amz-Date').slice(0, 8),
        'X-Amz-Credential must be scoped to the X-Amz-Date day',
    ],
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
        throw malformed(broken[1]);
    }
    const [accessKeyId, ...scope] = credential(query);
    const amzDate = param(query, 'X-Amz-Date');
    return {
        accessKeyId,
        scope,
        region: scope[1],
        amzDate,
        expiresAt: signedAt(amzDate) + Number(param(query, 'X-Amz-Expires')) * 1000,
        signedHeaders: param(query, 'X-Amz-SignedHeaders'),
        signature: param(query, 'X-Amz-Signature'),
    };
}

/** A query parameter, `''` when absent (so the format rules above fail on it). */
function param(query: URLSearchParams, name: string): string {
    return query.get(name) ?? '';
}

/** `X-Amz-Credential` split on `/`: access key id, date, region, service, terminator. */
function credential(query: URLSearchParams): string[] {
    return param(query, 'X-Amz-Credential').split('/');
}

/** True when a SigV4 parameter appears more than once, whatever the case of its name. */
function repeatsSigV4Param(query: URLSearchParams): boolean {
    const names = [...query.keys()].map((name) => name.toLowerCase()).filter((name) => SIGV4_PARAMS.has(name));
    return new Set(names).size !== names.length;
}

/**
 * A `YYYYMMDDTHHMMSSZ` `X-Amz-Date` (the rule above) in epoch milliseconds,
 * refused unless it names a real UTC instant: `Date.parse` rejects month 13
 * and second 60 but rolls February 30 over, so the instant must also print
 * back as the same ISO string.
 */
function signedAt(amzDate: string): number {
    const iso = amzDate.replace(AMZ_DATE, '$1-$2-$3T$4:$5:$6.000Z');
    const ms = Date.parse(iso);
    if (Number.isNaN(ms) || new Date(ms).toISOString() !== iso) {
        throw malformed('X-Amz-Date must be a real UTC instant');
    }
    return ms;
}

function malformed(message: string): Error {
    return s3Refusal(400, 'AuthorizationQueryParametersError', message);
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

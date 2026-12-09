/**
 * Checks 14 and 15 of `serveS3`: a `Content-MD5` header must be the base64
 * of 16 bytes, and it and every `x-amz-checksum-*` value a PUT supplies, as
 * a header or a query parameter, must equal that digest of the body.
 *
 * The CRCs are pure (no `zlib.crc32`, which needs Node 22.2 while `engines`
 * is `>=22`; no `@aws-crypto/*`, which would be a new runtime dependency).
 */
import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { s3Refusal } from './s3-errors.js';

/** A reflected CRC with all-ones init and xor-out, width 32 or 64, its polynomial split in 32-bit halves. */
interface ReflectedCrc {
    readonly width: 32 | 64;
    readonly polyHigh: number;
    readonly polyLow: number;
}

type Digest = (body: Uint8Array) => Buffer;

/** A digest value the request supplied: the header or query parameter name (lowercase), the value, its digest. */
type SuppliedDigest = readonly [name: string, value: string, digest: Digest];

const CHECKSUM_PREFIX = 'x-amz-checksum-';

/** Keyed by header (and query parameter) name, lowercase. */
const CHECKSUMS: ReadonlyMap<string, Digest> = new Map([
    [`${CHECKSUM_PREFIX}crc64nvme`, crcDigest({ width: 64, polyHigh: 0x9a6c9329, polyLow: 0xac4bc9b5 })],
    [`${CHECKSUM_PREFIX}crc32`, crcDigest({ width: 32, polyHigh: 0, polyLow: 0xedb88320 })],
    [`${CHECKSUM_PREFIX}crc32c`, crcDigest({ width: 32, polyHigh: 0, polyLow: 0x82f63b78 })],
    [`${CHECKSUM_PREFIX}sha256`, hashDigest('sha256')],
    [`${CHECKSUM_PREFIX}sha1`, hashDigest('sha1')],
]);

/** A header only: S3 takes no `Content-MD5` query parameter. */
const CONTENT_MD5 = 'content-md5';
const MD5_BYTES = 16;

const HEADER_DIGESTS: ReadonlyMap<string, Digest> = new Map([...CHECKSUMS, [CONTENT_MD5, hashDigest('md5')]]);

/**
 * Throws 400 InvalidDigest when `Content-MD5` is not the base64 of 16 bytes
 * (check 14), then 400 BadDigest when any supplied digest differs from the
 * body's (check 15).
 */
export function verifyDigests(body: Uint8Array, headers: IncomingHttpHeaders, query: URLSearchParams): void {
    const contentMd5 = headers[CONTENT_MD5];
    if (contentMd5 !== undefined && !isBase64Of(String(contentMd5), MD5_BYTES)) {
        throw s3Refusal(400, 'InvalidDigest', 'The Content-MD5 you specified was invalid.');
    }
    for (const [name, value, digest] of suppliedDigests(headers, query)) {
        if (digest(body).toString('base64') !== value) {
            throw s3Refusal(
                400,
                'BadDigest',
                `The ${name} you specified did not match the calculated digest of the body.`,
            );
        }
    }
}

/** The canonical base64 of exactly `length` bytes (decoding is lenient, so the value must encode back to itself). */
function isBase64Of(value: string, length: number): boolean {
    const bytes = Buffer.from(value, 'base64');
    return bytes.length === length && bytes.toString('base64') === value;
}

/**
 * `Content-MD5` and `x-amz-checksum-*` headers, then `x-amz-checksum-*` query
 * parameters; unknown algorithms are ignored.
 */
function suppliedDigests(headers: IncomingHttpHeaders, query: URLSearchParams): SuppliedDigest[] {
    const fromHeaders = Object.entries(headers).map(([name, value]) => [name, String(value)] as const);
    const fromQuery = [...query].map(([name, value]) => [name.toLowerCase(), value] as const);
    return [...withDigest(fromHeaders, HEADER_DIGESTS), ...withDigest(fromQuery, CHECKSUMS)];
}

function withDigest(
    entries: ReadonlyArray<readonly [string, string]>,
    digests: ReadonlyMap<string, Digest>,
): SuppliedDigest[] {
    return entries.flatMap(([name, value]): SuppliedDigest[] => {
        const digest = digests.get(name);
        return digest === undefined ? [] : [[name, value, digest]];
    });
}

function hashDigest(algorithm: 'md5' | 'sha1' | 'sha256'): Digest {
    return (body) => createHash(algorithm).update(body).digest();
}

function crcDigest(crc: ReflectedCrc): Digest {
    const table = crcTable(crc);
    const initHigh = crc.width === 64 ? 0xffffffff : 0;
    return (body) => {
        let high = initHigh;
        let low = 0xffffffff;
        for (const byte of body) {
            const index = (low ^ byte) & 0xff;
            low = (((low >>> 8) | (high << 24)) ^ table.low[index]) >>> 0;
            high = ((high >>> 8) ^ table.high[index]) >>> 0;
        }
        const out = Buffer.alloc(8);
        out.writeUInt32BE((high ^ initHigh) >>> 0, 0);
        out.writeUInt32BE((low ^ 0xffffffff) >>> 0, 4);
        return out.subarray(8 - crc.width / 8);
    };
}

/** The byte-at-a-time table: entry `i` is byte `i` run through eight reflected shift steps. */
function crcTable(crc: ReflectedCrc): { readonly high: Uint32Array; readonly low: Uint32Array } {
    const high = new Uint32Array(256);
    const low = new Uint32Array(256);
    for (let byte = 0; byte < 256; byte += 1) {
        [high[byte], low[byte]] = tableEntry(byte, crc);
    }
    return { high, low };
}

function tableEntry(byte: number, crc: ReflectedCrc): readonly [high: number, low: number] {
    let high = 0;
    let low = byte;
    for (let bit = 0; bit < 8; bit += 1) {
        // All ones when the bit shifted out is set, so the polynomial is xored in; else zero.
        const mask = -(low & 1);
        low = (((low >>> 1) | (high << 31)) ^ (crc.polyLow & mask)) >>> 0;
        high = ((high >>> 1) ^ (crc.polyHigh & mask)) >>> 0;
    }
    return [high, low];
}

/**
 * Check 12 of `serveS3`: every `x-amz-checksum-*` value a PUT supplies, as a
 * header or a query parameter, must equal that checksum of the body.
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

const ALGORITHMS: ReadonlyMap<string, Digest> = new Map([
    ['crc64nvme', crcDigest({ width: 64, polyHigh: 0x9a6c9329, polyLow: 0xac4bc9b5 })],
    ['crc32', crcDigest({ width: 32, polyHigh: 0, polyLow: 0xedb88320 })],
    ['crc32c', crcDigest({ width: 32, polyHigh: 0, polyLow: 0x82f63b78 })],
    ['sha256', (body) => createHash('sha256').update(body).digest()],
    ['sha1', (body) => createHash('sha1').update(body).digest()],
]);

const PREFIX = 'x-amz-checksum-';

/** Throws 400 BadDigest when any supplied checksum differs from the body's. */
export function verifyChecksums(body: Uint8Array, headers: IncomingHttpHeaders, query: URLSearchParams): void {
    for (const [name, value] of suppliedChecksums(headers, query)) {
        const digest = ALGORITHMS.get(name.slice(PREFIX.length));
        if (digest !== undefined && digest(body).toString('base64') !== value) {
            throw s3Refusal(
                400,
                'BadDigest',
                `The ${name} you specified did not match the calculated checksum of the body.`,
            );
        }
    }
}

function suppliedChecksums(headers: IncomingHttpHeaders, query: URLSearchParams): Array<readonly [string, string]> {
    const fromHeaders = Object.entries(headers).map(([name, value]) => [name, String(value)] as const);
    const fromQuery = [...query].map(([name, value]) => [name.toLowerCase(), value] as const);
    return [...fromHeaders, ...fromQuery].filter(([name]) => name.startsWith(PREFIX));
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

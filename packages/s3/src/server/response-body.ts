/**
 * The bytes of a resolved GetObject's `Body`, whatever form a forward or a
 * probe answer gave it: bytes, a string, an SDK-style body with a transform
 * helper, a Node `Readable` or web `ReadableStream`, or `undefined`.
 */

const TRANSFORM_HELPERS = ['transformToByteArray', 'transformToString'] as const;

export async function responseBodyBytes(body: unknown): Promise<Buffer> {
    if (body === undefined) return Buffer.alloc(0);
    const plain = plainBytes(body);
    if (plain !== undefined) return plain;
    const transform = transformHelper(body);
    if (transform !== undefined) return bytesOrThrow(await transform());
    if (isAsyncIterable(body)) return collect(body);
    throw unservable(body);
}

/** A `Uint8Array` or a string (UTF-8); `undefined` for anything else. */
function plainBytes(value: unknown): Buffer | undefined {
    if (typeof value === 'string') return Buffer.from(value, 'utf8');
    if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    return undefined;
}

/** The first SDK transform helper `body` has, bound to it. */
function transformHelper(body: unknown): (() => unknown) | undefined {
    if (typeof body !== 'object' || body === null) return undefined;
    const name = TRANSFORM_HELPERS.find((helper) => typeof Reflect.get(body, helper) === 'function');
    return name === undefined ? undefined : (): unknown => Reflect.apply(Reflect.get(body, name), body, []);
}

/** Node `Readable` and web `ReadableStream` are both async-iterable in Node. */
function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
    return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

async function collect(stream: AsyncIterable<unknown>): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
        chunks.push(bytesOrThrow(chunk));
    }
    return Buffer.concat(chunks);
}

function bytesOrThrow(value: unknown): Buffer {
    const bytes = plainBytes(value);
    if (bytes === undefined) throw unservable(value);
    return bytes;
}

function unservable(value: unknown): Error {
    return new Error(`serveS3: cannot serve a GetObject Body (or chunk) of type ${typeof value}`);
}

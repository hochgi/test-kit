/**
 * The `Body` of an in-memory `GetObject` result: a Node `Readable` over the
 * stored bytes with the three helpers of the SDK's Node `sdkStreamMixin`
 * (`@smithy/util-stream`), sharing its one "transformed" flag and its error
 * texts. As with the SDK, a `Body` can be transformed once.
 */
import { Readable } from 'node:stream';

const ALREADY_TRANSFORMED = 'The stream has already been transformed.';
const CONSUMED_BY_OTHERS = 'The stream has been consumed by other callbacks.';

export interface InMemoryBody extends Readable {
    transformToByteArray(): Promise<Uint8Array>;
    transformToString(encoding?: string): Promise<string>;
    transformToWebStream(): ReadableStream<Uint8Array>;
}

/** A fresh, read-once `Body` over `bytes` (one per `GetObject`). */
export function makeBodyStream(bytes: Buffer): InMemoryBody {
    const stream = Readable.from(bytes);
    let transformed = false;

    const transformToByteArray = async (): Promise<Uint8Array> => {
        if (transformed) throw new Error(ALREADY_TRANSFORMED);
        transformed = true;
        return new Uint8Array(bytes);
    };

    return Object.assign(stream, {
        transformToByteArray,
        transformToString: async (encoding?: string): Promise<string> => decode(await transformToByteArray(), encoding),
        transformToWebStream: (): ReadableStream<Uint8Array> => {
            if (transformed) throw new Error(ALREADY_TRANSFORMED);
            // Piped, resumed, or given a 'data' listener: its bytes are someone else's.
            if (stream.readableFlowing !== null) throw new Error(CONSUMED_BY_OTHERS);
            transformed = true;
            return Readable.toWeb(stream);
        },
    });
}

/** The SDK's decoding: a Node encoding through Buffer, any other label through TextDecoder. */
function decode(bytes: Uint8Array, encoding = 'utf-8'): string {
    if (Buffer.isEncoding(encoding)) {
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(encoding);
    }
    return new TextDecoder(encoding).decode(bytes);
}

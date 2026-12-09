/**
 * `onObjectCreated` for `serveS3`: the S3 `ObjectCreated:Put` record of a
 * successful PUT, handed to the callback without awaiting it.
 */

/** The `ObjectCreated:Put` record passed to `ServeS3Options.onObjectCreated`. */
export interface S3ObjectCreatedEvent {
    readonly eventVersion: '2.1';
    readonly eventSource: 'aws:s3';
    /** The region of the URL's credential scope. */
    readonly awsRegion: string;
    /** `new Date(clock.now()).toISOString()`. */
    readonly eventTime: string;
    readonly eventName: 'ObjectCreated:Put';
    readonly s3: {
        readonly s3SchemaVersion: '1.0';
        /** `arn` is `arn:aws:s3:::<name>`. */
        readonly bucket: { readonly name: string; readonly arn: string };
        readonly object: {
            /** Each `/`-separated segment form-urlencoded (as `URLSearchParams` serializes), `/` kept. */
            readonly key: string;
            /** Body bytes. */
            readonly size: number;
            /** The response ETag without quotes. */
            readonly eTag: string;
        };
    };
}

export interface CreatedObject {
    readonly region: string;
    readonly bucket: string;
    /** Decoded. */
    readonly key: string;
    readonly size: number;
    /** As in the response header, quoted. */
    readonly etag: string;
    /** `clock.now()` when the PUT resolved. */
    readonly at: number;
}

export function objectCreatedEvent(object: CreatedObject): S3ObjectCreatedEvent {
    return {
        eventVersion: '2.1',
        eventSource: 'aws:s3',
        awsRegion: object.region,
        eventTime: new Date(object.at).toISOString(),
        eventName: 'ObjectCreated:Put',
        s3: {
            s3SchemaVersion: '1.0',
            bucket: { name: object.bucket, arn: `arn:aws:s3:::${object.bucket}` },
            object: { key: eventKey(object.key), size: object.size, eTag: object.etag.replace(/^"(.*)"$/, '$1') },
        },
    };
}

/**
 * Calls `callback` now and does not wait for it. A throw or a rejection goes
 * to `console.error` (as `rig.close()` reports close errors) and never
 * reaches the HTTP response.
 */
export function reportObjectCreated(
    callback: (event: S3ObjectCreatedEvent) => void | Promise<void>,
    event: S3ObjectCreatedEvent,
): void {
    try {
        Promise.resolve(callback(event)).catch(logCallbackError);
    } catch (error) {
        logCallbackError(error);
    }
}

function logCallbackError(error: unknown): void {
    console.error('serveS3: onObjectCreated failed:', error);
}

/**
 * S3's event encoding of a key: each `/`-segment as
 * `application/x-www-form-urlencoded`, which keeps ASCII alphanumerics and
 * `*-._`, writes space as `+` and percent-encodes every other UTF-8 byte.
 * `encodeURIComponent` also keeps `!'()~`, so those are encoded here. It
 * never throws: the key is `decodeURIComponent` of a `req.url` Node reads as
 * latin1, which yields no lone surrogate.
 */
function eventKey(key: string): string {
    return key
        .split('/')
        .map((segment) =>
            encodeURIComponent(segment)
                .replace(/[!'()~]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
                .replace(/%20/g, '+'),
        )
        .join('/');
}

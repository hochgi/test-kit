import type { Clock, ProbedResource, Rig } from '@hochgi/test-kit';
import type { ProbedS3Adapter } from '../s3-client/factory.js';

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
            /** URL-encoded as S3 does: per segment, '/' kept, space as '+'. */
            readonly key: string;
            /** Body bytes. */
            readonly size: number;
            /** The response ETag without quotes. */
            readonly eTag: string;
        };
    };
}

/**
 * Starts a loopback S3 endpoint over a probed S3 adapter. Not implemented yet
 * (GH-33 phase 2 skeleton): it only rejects, so the suite compiles.
 */
export async function serveS3(_options: ServeS3Options): Promise<S3Endpoint> {
    throw new Error('serveS3: not implemented');
}

/**
 * Read a presigned S3 (SigV4) URL into its assertion-friendly parts.
 * Pure and dependency-free.
 */
export interface ParsedPresignedUrl {
    readonly bucket: string;
    readonly key: string;
    readonly expiresIn: number;
    readonly signedHeaders: readonly string[];
    readonly credential: {
        readonly accessKeyId: string;
        /** yyyymmdd from the credential scope. */
        readonly date: string;
        readonly region: string;
        readonly service: string;
    };
    readonly securityToken: string | undefined;
    /** Raw `X-Amz-Date`, e.g. `20261129T120000Z`. */
    readonly signingDate: string;
    readonly hoisted: Readonly<Record<string, string>>;
}

/** The SigV4 query parameters, lower-cased. They never appear in `hoisted`. */
const SIGV4_PARAMS: ReadonlySet<string> = new Set([
    'x-amz-algorithm',
    'x-amz-credential',
    'x-amz-date',
    'x-amz-expires',
    'x-amz-signedheaders',
    'x-amz-signature',
    'x-amz-security-token',
]);

/**
 * `<bucket>.s3.…` or `<bucket>.s3-…`: virtual-hosted style. Greedy, so the
 * bucket is everything before the LAST `.s3.` / `.s3-` marker (bucket names
 * may themselves contain `.s3-`, e.g. `foo.s3-backups`).
 */
const VIRTUAL_HOSTED_HOST = /^(.+)\.s3[.-]/;

const NON_NEGATIVE_INTEGER = /^\d+$/;

export function parsePresignedUrl(url: string | URL): ParsedPresignedUrl {
    const parsed = new URL(url);
    const query = parsed.searchParams;
    const credential = required(query, 'X-Amz-Credential');
    const signingDate = required(query, 'X-Amz-Date');
    const expires = required(query, 'X-Amz-Expires');
    const signedHeaders = required(query, 'X-Amz-SignedHeaders');
    return {
        ...bucketAndKey(parsed),
        expiresIn: parseExpires(expires),
        signedHeaders: signedHeaders.split(';'),
        credential: parseCredential(credential),
        securityToken: query.get('X-Amz-Security-Token') ?? undefined,
        signingDate,
        hoisted: hoistedParams(query),
    };
}

function required(query: URLSearchParams, name: string): string {
    const value = query.get(name);
    if (value === null) {
        throw new Error(`parsePresignedUrl: missing query parameter ${name}; not a presigned S3 URL.`);
    }
    return value;
}

function bucketAndKey(url: URL): { readonly bucket: string; readonly key: string } {
    const path = url.pathname.replace(/^\//, '');
    const virtualHosted = VIRTUAL_HOSTED_HOST.exec(url.hostname);
    if (virtualHosted) {
        return { bucket: decodeURIComponent(virtualHosted[1]), key: decodeURIComponent(path) };
    }
    const slash = path.indexOf('/');
    const bucket = slash === -1 ? path : path.slice(0, slash);
    const key = slash === -1 ? '' : path.slice(slash + 1);
    return { bucket: decodeURIComponent(bucket), key: decodeURIComponent(key) };
}

function parseExpires(value: string): number {
    if (!NON_NEGATIVE_INTEGER.test(value)) {
        throw new Error(`parsePresignedUrl: X-Amz-Expires must be a non-negative integer, got '${value}'.`);
    }
    return Number(value);
}

function parseCredential(value: string): ParsedPresignedUrl['credential'] {
    const parts = value.split('/');
    if (parts.length !== 5) {
        throw new Error(
            `parsePresignedUrl: X-Amz-Credential must be <accessKeyId>/<date>/<region>/<service>/aws4_request, got '${value}'.`,
        );
    }
    const [accessKeyId, date, region, service] = parts;
    return { accessKeyId, date, region, service };
}

function hoistedParams(query: URLSearchParams): Record<string, string> {
    const hoisted: Record<string, string> = {};
    for (const [name, value] of query) {
        const lower = name.toLowerCase();
        if (lower.startsWith('x-amz-') && !SIGV4_PARAMS.has(lower)) {
            hoisted[name] = value;
        }
    }
    return hoisted;
}

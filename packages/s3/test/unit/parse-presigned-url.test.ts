/**
 * GH-19: parsePresignedUrl reads a presigned S3 (SigV4) URL for assertions.
 * Pure, no backing: every input here is a literal URL string.
 */
import { describe, expect, it } from 'vitest';
import { parsePresignedUrl, type ParsedPresignedUrl } from '@hochgi/test-kit-s3';

const SIGNATURE = 'deadbeefsignature';

const QUERY =
    'X-Amz-Algorithm=AWS4-HMAC-SHA256' +
    '&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD' +
    '&X-Amz-Credential=AKID%2F20261129%2Feu-west-1%2Fs3%2Faws4_request' +
    '&X-Amz-Date=20261129T120000Z' +
    '&X-Amz-Expires=900' +
    '&X-Amz-Security-Token=tok' +
    `&X-Amz-Signature=${SIGNATURE}` +
    '&X-Amz-SignedHeaders=content-length%3Bhost' +
    '&x-amz-checksum-crc64nvme=AAAAAAAAAAA%3D' +
    '&x-id=PutObject';

const VIRTUAL_HOSTED = `https://my-bucket.s3.eu-west-1.amazonaws.com/a/b.pdf?${QUERY}`;

/** Rebuilds QUERY with one parameter replaced, or dropped when `value` is undefined. */
function queryWith(name: string, value: string | undefined): string {
    const params = new URLSearchParams(QUERY);
    if (value === undefined) params.delete(name);
    else params.set(name, value);
    return params.toString();
}

describe('parsePresignedUrl', () => {
    it('round-trips a virtual-hosted URL', () => {
        const expected: ParsedPresignedUrl = {
            bucket: 'my-bucket',
            key: 'a/b.pdf',
            expiresIn: 900,
            signedHeaders: ['content-length', 'host'],
            credential: { accessKeyId: 'AKID', date: '20261129', region: 'eu-west-1', service: 's3' },
            securityToken: 'tok',
            signingDate: '20261129T120000Z',
            hoisted: {
                'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD',
                'x-amz-checksum-crc64nvme': 'AAAAAAAAAAA=',
            },
        };

        expect(parsePresignedUrl(VIRTUAL_HOSTED)).toEqual(expected);
    });

    it('round-trips a path-style URL', () => {
        const parsed = parsePresignedUrl(`https://s3.us-east-1.amazonaws.com/b/tenants/42/x.pdf?${QUERY}`);

        expect(parsed.bucket).toBe('b');
        expect(parsed.key).toBe('tenants/42/x.pdf');
    });

    it('a custom endpoint parses as path-style', () => {
        const parsed = parsePresignedUrl(`http://localhost:4566/my-bucket/k.txt?${QUERY}`);

        expect(parsed.bucket).toBe('my-bucket');
        expect(parsed.key).toBe('k.txt');
    });

    it('decodes a key with encoded characters', () => {
        const parsed = parsePresignedUrl(`https://my-bucket.s3.eu-west-1.amazonaws.com/a%20b/%C3%BC%2Bx.pdf?${QUERY}`);

        expect(parsed.bucket).toBe('my-bucket');
        expect(parsed.key).toBe('a b/ü+x.pdf');
    });

    it('no security token', () => {
        const parsed = parsePresignedUrl(
            `https://my-bucket.s3.eu-west-1.amazonaws.com/k?${queryWith('X-Amz-Security-Token', undefined)}`,
        );

        expect(parsed.securityToken).toBeUndefined();
    });

    it('rejects a URL that is not presigned', () => {
        expect(() => parsePresignedUrl('https://my-bucket.s3.amazonaws.com/k')).toThrow(/X-Amz-Credential/);
    });

    it('rejects a malformed X-Amz-Expires or X-Amz-Credential', () => {
        const base = 'https://my-bucket.s3.eu-west-1.amazonaws.com/k';

        expect(() => parsePresignedUrl(`${base}?${queryWith('X-Amz-Expires', 'soon')}`)).toThrow(/X-Amz-Expires/);
        expect(() => parsePresignedUrl(`${base}?${queryWith('X-Amz-Credential', 'AKID')}`)).toThrow(/X-Amz-Credential/);
    });
});

describe('parsePresignedUrl requirement details', () => {
    const base = 'https://my-bucket.s3.eu-west-1.amazonaws.com/k';

    it.each(['X-Amz-Credential', 'X-Amz-Date', 'X-Amz-Expires', 'X-Amz-SignedHeaders'])(
        'throws naming %s when it is missing, saying the URL is not a presigned S3 URL',
        (name) => {
            const read = (): ParsedPresignedUrl => parsePresignedUrl(`${base}?${queryWith(name, undefined)}`);

            expect(read).toThrow(Error);
            expect(read).toThrow(name);
            expect(read).toThrow(/not a presigned S3 URL/i);
        },
    );

    it.each(['-1', '1.5', ''])('throws naming X-Amz-Expires when it is %j (not a non-negative integer)', (value) => {
        expect(() => parsePresignedUrl(`${base}?${queryWith('X-Amz-Expires', value)}`)).toThrow(/X-Amz-Expires/);
    });

    it('accepts X-Amz-Expires of 0', () => {
        expect(parsePresignedUrl(`${base}?${queryWith('X-Amz-Expires', '0')}`).expiresIn).toBe(0);
    });

    it('throws naming X-Amz-Credential when the credential has the wrong number of parts', () => {
        const fourParts = 'AKID/20261129/eu-west-1/s3';
        expect(() => parsePresignedUrl(`${base}?${queryWith('X-Amz-Credential', fourParts)}`)).toThrow(
            /X-Amz-Credential/,
        );
    });

    it("an unparseable string throws the URL constructor's error", () => {
        expect(() => parsePresignedUrl('not a url')).toThrow(TypeError);
    });

    it('accepts a URL instance as well as a string', () => {
        expect(parsePresignedUrl(new URL(VIRTUAL_HOSTED))).toEqual(parsePresignedUrl(VIRTUAL_HOSTED));
    });

    it('a path-style URL with no key gives an empty key', () => {
        const parsed = parsePresignedUrl(`https://s3.us-east-1.amazonaws.com/b?${QUERY}`);

        expect(parsed.bucket).toBe('b');
        expect(parsed.key).toBe('');
    });

    it('a dashed-region virtual-hosted host (<bucket>.s3-<region>) is virtual-hosted', () => {
        const parsed = parsePresignedUrl(`https://my-bucket.s3-eu-west-1.amazonaws.com/a/b.pdf?${QUERY}`);

        expect(parsed.bucket).toBe('my-bucket');
        expect(parsed.key).toBe('a/b.pdf');
    });

    it('a virtual-hosted bucket whose name contains .s3- splits on the last .s3 marker', () => {
        const parsed = parsePresignedUrl(`https://foo.s3-backups.s3.us-east-1.amazonaws.com/a/b.pdf?${QUERY}`);

        expect(parsed.bucket).toBe('foo.s3-backups');
        expect(parsed.key).toBe('a/b.pdf');
    });

    it('percent-decodes a path-style bucket and key', () => {
        const parsed = parsePresignedUrl(`http://localhost:4566/my%2Dbucket/a%20b.txt?${QUERY}`);

        expect(parsed.bucket).toBe('my-bucket');
        expect(parsed.key).toBe('a b.txt');
    });

    it('keeps signed headers in URL order', () => {
        const parsed = parsePresignedUrl(`${base}?${queryWith('X-Amz-SignedHeaders', 'host;content-type;a-first')}`);

        expect(parsed.signedHeaders).toEqual(['host', 'content-type', 'a-first']);
    });

    it('hoisted excludes the seven SigV4 parameters case-insensitively and keeps other x-amz-* keys as written', () => {
        const query =
            `${QUERY}&x-amz-signature=lowercase-sig&X-AMZ-ALGORITHM=dup&x-amz-security-token=dup` +
            '&X-Amz-Meta-Owner=team%20a&response-content-type=text%2Fplain';

        const parsed = parsePresignedUrl(`${base}?${query}`);

        expect(parsed.hoisted).toEqual({
            'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD',
            'x-amz-checksum-crc64nvme': 'AAAAAAAAAAA=',
            'X-Amz-Meta-Owner': 'team a',
        });
    });

    it('does not return the signature anywhere', () => {
        const parsed = parsePresignedUrl(VIRTUAL_HOSTED);

        expect(JSON.stringify(parsed)).not.toContain(SIGNATURE);
    });
});

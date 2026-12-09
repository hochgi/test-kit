/**
 * S3 error responses for `serveS3`. A refused request and a rejected probe
 * call answer the same way: status from `$metadata.httpStatusCode`, `<Code>`
 * from `name`, `<Message>` from `message`.
 */
import type { ServerResponse } from 'node:http';
import { S3ServiceException } from '@aws-sdk/client-s3';

interface S3ErrorParts {
    readonly status: number;
    readonly code: string;
    readonly message: string;
}

/** A refusal shaped like the backing's errors, so one mapping serves both. */
export function s3Refusal(status: number, code: string, message: string): S3ServiceException {
    return new S3ServiceException({
        name: code,
        $fault: 'client',
        $metadata: { httpStatusCode: status },
        message,
    });
}

/** Writes `error` as S3 does: XML body, except for HEAD and 304, which carry the status only. */
export function writeS3Error(res: ServerResponse, method: string | undefined, error: unknown): void {
    const { status, code, message } = errorParts(error);
    if (method === 'HEAD' || status === 304) {
        res.writeHead(status).end();
        return;
    }
    const xml = errorXml(code, message);
    res.writeHead(status, { 'Content-Type': 'application/xml', 'Content-Length': Buffer.byteLength(xml) }).end(xml);
}

/**
 * The raw HTTP/1.1 400 written on the socket when a body ends before its
 * `Content-Length`: Node reports that as a `clientError`, where no
 * `ServerResponse` exists.
 */
export function rawIncompleteBodyResponse(): string {
    const xml = errorXml(
        'IncompleteBody',
        'You did not provide the number of bytes specified by the Content-Length HTTP header.',
    );
    return [
        'HTTP/1.1 400 Bad Request',
        'Content-Type: application/xml',
        `Content-Length: ${Buffer.byteLength(xml)}`,
        'Connection: close',
        '',
        xml,
    ].join('\r\n');
}

function errorParts(error: unknown): S3ErrorParts {
    const record = isRecord(error) ? error : {};
    const metadata = isRecord(record.$metadata) ? record.$metadata : {};
    const name = typeof record.name === 'string' ? record.name : '';
    return {
        status: typeof metadata.httpStatusCode === 'number' ? metadata.httpStatusCode : 500,
        code: name === '' || name === 'Error' ? 'InternalError' : name,
        message: typeof record.message === 'string' ? record.message : String(error),
    };
}

function errorXml(code: string, message: string): string {
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n' +
        `<Error><Code>${escapeXml(code)}</Code><Message>${escapeXml(message)}</Message></Error>`
    );
}

const XML_ESCAPES: Readonly<Record<string, string>> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
};

function escapeXml(text: string): string {
    return text.replace(/[&<>"']/g, (char) => XML_ESCAPES[char]);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

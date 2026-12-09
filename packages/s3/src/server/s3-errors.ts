/**
 * S3 error responses for `serveS3`. A refused request and a rejected call on
 * `s3.adapter` answer as S3 errors: an `S3ErrorAnswer`. Any other failure is
 * the endpoint's own and answers 500 `InternalError` with its message.
 */
import type { ServerResponse } from 'node:http';

interface S3ErrorParts {
    readonly status: number;
    readonly code: string;
    readonly message: string;
}

/** A failure that answers as an S3 error with its own status and code: a refusal, or a mapped rejection. */
export class S3ErrorAnswer extends Error implements S3ErrorParts {
    readonly status: number;
    readonly code: string;

    constructor(parts: S3ErrorParts) {
        super(parts.message);
        this.name = 'S3ErrorAnswer';
        this.status = parts.status;
        this.code = parts.code;
    }
}

const INTERNAL_ERROR = 'InternalError';

export function s3Refusal(status: number, code: string, message: string): S3ErrorAnswer {
    return new S3ErrorAnswer({ status, code, message });
}

/**
 * A rejection of `s3.adapter.send` as S3 answers it: status from
 * `$metadata.httpStatusCode` when it is an integer from 300 to 599 (else
 * 500), `<Code>` from `name` (`InternalError` when it is not a non-empty
 * string other than `Error`), `<Message>` from `message`.
 */
export function rejectionAnswer(error: unknown): S3ErrorAnswer {
    const record = isRecord(error) ? error : {};
    const metadata = isRecord(record.$metadata) ? record.$metadata : {};
    const name = typeof record.name === 'string' ? record.name : '';
    return new S3ErrorAnswer({
        status: errorStatus(metadata.httpStatusCode),
        code: name === '' || name === 'Error' ? INTERNAL_ERROR : name,
        message: typeof record.message === 'string' ? record.message : String(error),
    });
}

/**
 * Writes `error` as S3 does: XML body, except for HEAD and 304, which carry
 * the status only. An `S3ErrorAnswer` keeps its status and code; anything
 * else is 500 `InternalError`.
 */
export function writeS3Error(res: ServerResponse, method: string | undefined, error: unknown): void {
    const { status, code, message } = error instanceof S3ErrorAnswer ? error : internalError(error);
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

/**
 * An integer from 300 to 599 (an S3 error's status, 304 included) as is;
 * anything else, which Node may refuse to write or answer as an upgrade, as 500.
 */
function errorStatus(value: unknown): number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 300 && value <= 599 ? value : 500;
}

function internalError(error: unknown): S3ErrorParts {
    return { status: 500, code: INTERNAL_ERROR, message: error instanceof Error ? error.message : String(error) };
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

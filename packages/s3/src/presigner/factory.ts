import {
    createProbeRoot,
    makeForwardablePending,
    type CallRecord,
    type Duration,
    type ForwardablePendingCall,
    type ForwardableSelection,
    type Rig,
    type ProbeRoot,
    type ProbedAdapterWithLifecycle,
} from '@hochgi/test-kit';
import type { S3Client } from '@aws-sdk/client-s3';
import type { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { RequestPresigningArguments } from '@aws-sdk/types';
import type {
    PresignCall,
    PresignerAdapter,
    PresignerProbe,
    PresignPendingCall,
    S3CommandConstructor,
} from '../types.js';

const PRESIGNER_PACKAGE = '@aws-sdk/s3-request-presigner';

export interface CreateProbedPresignerAdapterOptions {
    readonly harness: Rig;
    readonly defaultTimeout?: Duration;
}

export type ProbedPresignerAdapter = ProbedAdapterWithLifecycle<PresignerAdapter, PresignerProbe>;

type SignUrlCommand = Parameters<PresignerAdapter['signUrl']>[1];

export function createProbedPresignerAdapter(options: CreateProbedPresignerAdapterOptions): ProbedPresignerAdapter {
    const root: ProbeRoot<PresignCall, PresignPendingCall> = createProbeRoot<PresignCall, PresignPendingCall>({
        harness: options.harness,
        defaultTimeout: options.defaultTimeout,
        forwardable: true,
        pendingFactory: (record) => makePresignPending(record as CallRecord<PresignCall, PresignPendingCall>),
        // No default rule. Calls park until the test answers, rejects or
        // forwards them explicitly.
    });

    const probe = root.probe as unknown as PresignerProbe;
    (probe as { command: (arg: S3CommandConstructor | string) => unknown }).command = (
        arg: S3CommandConstructor | string,
    ) => {
        const name = typeof arg === 'string' ? arg : arg.name;
        return root.probe.filter(
            (call) => call.commandName === name,
            `commandName === '${name}'`,
        ) as unknown as ForwardableSelection<PresignCall, PresignPendingCall>;
    };

    // `signUrl` has the shape of the SDK's `getSignedUrl` and records every
    // call (client, command name, command input, options) on the probe. With
    // no rule a call parks. An explicit forward signs for real: it lazily
    // loads the optional peer `@aws-sdk/s3-request-presigner` and hands the
    // recorded client, the original command and the options to its
    // `getSignedUrl` verbatim, so signing and header hoisting are the SDK's.
    const signUrl = ((
        client: S3Client,
        command: SignUrlCommand,
        optsArg?: RequestPresigningArguments,
    ): Promise<string> => {
        const commandName = (command as { constructor?: { name?: string } }).constructor?.name ?? 'UnknownCommand';
        const call: PresignCall = {
            commandName,
            commandInput: command.input,
            options: optsArg,
            client,
        };
        return root.recordCall(call, () => forwardToGetSignedUrl(call, command)) as Promise<string>;
    }) as PresignerAdapter['signUrl'];

    const adapter: PresignerAdapter = { signUrl };

    return {
        adapter,
        probe,
        async reset() {
            // No external state to reset for the presigner.
        },
        async close() {
            root.dispose();
        },
    };
}

async function forwardToGetSignedUrl(call: PresignCall, command: SignUrlCommand): Promise<string> {
    const { getSignedUrl } = await loadPresigner(call.commandName);
    return getSignedUrl(call.client, command, call.options);
}

async function loadPresigner(commandName: string): Promise<{ readonly getSignedUrl: typeof getSignedUrl }> {
    try {
        return await import('@aws-sdk/s3-request-presigner');
    } catch (cause) {
        throw new Error(
            `Cannot forward presign call for command '${commandName}': the optional peer ` +
                `'${PRESIGNER_PACKAGE}' could not be loaded. Install it to forward, or answer/reject the call.`,
            { cause },
        );
    }
}

function makePresignPending(record: CallRecord<PresignCall, PresignPendingCall>): PresignPendingCall {
    const base = makeForwardablePending<PresignCall>(
        record as CallRecord<PresignCall, ForwardablePendingCall<PresignCall>>,
        record.call.commandName,
    );
    const pending = Object.create(base) as ForwardablePendingCall<PresignCall>;
    for (const field of ['commandName', 'commandInput', 'options', 'client'] as const) {
        Object.defineProperty(pending, field, {
            get: () => record.call[field],
            enumerable: true,
            configurable: true,
        });
    }
    return pending as PresignPendingCall;
}

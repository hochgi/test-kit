/**
 * Type-level tests for the widened `Rig.attach`.
 *
 * Delta GH-33 (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md)
 * → MODIFIED "Requirement: Rig lifecycle behaviour" (acceptance item 8,
 *   type-level half):
 *
 *   attach<T extends ProbedAdapter<unknown, unknown> | ProbedResource>(adapter: T): T;
 *   attach<T extends ProbedAdapter<unknown, unknown> | ProbedResource>(adapter: Promise<T>): Promise<T>;
 *
 * Type-checked only (Vitest typecheck mode, packages/core/vite.config.ts);
 * never executed.
 */
import { describe, expectTypeOf, it } from 'vitest';
import type { Clock, Duration, ProbedAdapter, Rig, RigExpectations } from '@hochgi/test-kit';

declare const rig: Rig;

declare const clock: Clock;
declare const duration: Duration;
declare const expectations: RigExpectations;
/** How a hand-written 2.0-era `attach` was typed: adapters only, one signature. */
declare const legacyAttach: <T extends ProbedAdapter<unknown, unknown>>(adapter: T | Promise<T>) => T | Promise<T>;

describe('Rig.attach accepts a lifecycle-only resource', () => {
    it('a lifecycle-only resource is attached, reset and closed', () => {
        const r = rig.attach({ url: 'x', reset: () => {}, close: () => {} });
        expectTypeOf(r.url).toEqualTypeOf<string>();
        expectTypeOf(r).toEqualTypeOf<{ url: string; reset: () => void; close: () => void }>();
    });

    it('a promised resource is attached', () => {
        const attached = rig.attach(Promise.resolve({ reset: async () => {}, close: async () => {} }));
        expectTypeOf(attached).resolves.toEqualTypeOf<{
            reset: () => Promise<void>;
            close: () => Promise<void>;
        }>();
    });

    it('something that is neither does not type-check', () => {
        // @ts-expect-error -- { url } has neither adapter + probe nor reset + close.
        rig.attach({ url: 'x' });
    });

    it('a 2.0-style hand-written Rig still assigns to Rig', () => {
        const handWritten = {
            clock,
            defaultTimeout: duration,
            safetyTimeout: null,
            expect: expectations,
            attach: legacyAttach,
            reset: async (_options?: { keepRules?: boolean }) => {},
            close: async () => {},
        };
        const assigned: Rig = handWritten;
        expectTypeOf(assigned).toEqualTypeOf<Rig>();
    });
});

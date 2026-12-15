/**
 * Type-level tests for `sinonFakeClock` against real `@sinonjs/fake-timers`
 * clocks.
 *
 * Delta core-sinon-fake-clock-types
 * (docs/internal/spec/deltas/core-sinon-fake-clock-types.md)
 * → ADDED "Requirement: sinonFakeClock accepts @sinonjs/fake-timers clocks"
 *   (acceptance item 1).
 *
 * `@hochgi/test-kit` resolves to the published declarations
 * (packages/core/dist/index.d.ts), and `@sinonjs/fake-timers` to the types it
 * bundles, as a consumer would compile them. Type-checked only (Vitest
 * typecheck mode with test/types/tsconfig.json); never executed.
 */
import * as FakeTimers from '@sinonjs/fake-timers';
import { describe, expectTypeOf, it } from 'vitest';
import { sinonFakeClock } from '@hochgi/test-kit';
import type { Clock, SinonFakeTimers } from '@hochgi/test-kit';

describe('sinonFakeClock accepts @sinonjs/fake-timers clocks', () => {
    it('SinonFakeTimers has exactly the specified shape', () => {
        expectTypeOf<SinonFakeTimers>().toEqualTypeOf<{
            readonly now: number;
            tick(ms: number): void;
            tickAsync(ms: number): Promise<unknown>;
        }>();
    });

    it('every fake-timers clock is accepted', () => {
        expectTypeOf(sinonFakeClock(FakeTimers.install())).toEqualTypeOf<Clock>();
        expectTypeOf(sinonFakeClock(FakeTimers.install({ now: 0 }))).toEqualTypeOf<Clock>();
        expectTypeOf(sinonFakeClock(FakeTimers.withGlobal(globalThis).install())).toEqualTypeOf<Clock>();
        expectTypeOf(sinonFakeClock(FakeTimers.createClock())).toEqualTypeOf<Clock>();
        expectTypeOf(sinonFakeClock(FakeTimers.withGlobal(globalThis).createClock())).toEqualTypeOf<Clock>();
    });

    it('a 2.1.1-style stub still fits', () => {
        const stub: SinonFakeTimers = { now: 0, tick() {}, async tickAsync() {} };
        expectTypeOf(sinonFakeClock(stub)).toEqualTypeOf<Clock>();
    });

    it('an object missing now or tickAsync is rejected', () => {
        // @ts-expect-error -- no `now`: the clock's now() reads it.
        sinonFakeClock({ tick() {}, async tickAsync() {} });
        // @ts-expect-error -- no `tickAsync`: the clock's advance() awaits it.
        sinonFakeClock({ now: 0, tick() {} });
    });
});

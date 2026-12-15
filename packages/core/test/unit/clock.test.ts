import * as FakeTimers from '@sinonjs/fake-timers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createRig,
    manualClock,
    milliseconds,
    realClock,
    seconds,
    sinonFakeClock,
    viFakeClock,
} from '@hochgi/test-kit';

describe('realClock', () => {
    it('now() returns wall-clock ms', () => {
        const before = Date.now();
        const t = realClock().now();
        const after = Date.now();
        expect(t).toBeGreaterThanOrEqual(before);
        expect(t).toBeLessThanOrEqual(after);
    });

    it('advance() rejects with the spec error', async () => {
        await expect(realClock().advance(seconds(1))).rejects.toThrow(/realClock cannot advance/);
    });
});

describe('viFakeClock', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('advance() delegates to vi.advanceTimersByTimeAsync', async () => {
        const clock = viFakeClock();
        let fired = false;
        setTimeout(() => {
            fired = true;
        }, 100);

        expect(fired).toBe(false);
        await clock.advance(milliseconds(100));
        expect(fired).toBe(true);
    });

    it('advance() throws if vi.useFakeTimers() is not active', async () => {
        vi.useRealTimers();
        const clock = viFakeClock();
        await expect(clock.advance(milliseconds(100))).rejects.toThrow(/viFakeClock requires vi\.useFakeTimers/);
    });
});

describe('manualClock', () => {
    it('now() starts at 0; advance() bumps it', async () => {
        const clock = manualClock();
        expect(clock.now()).toBe(0);
        await clock.advance(milliseconds(500));
        expect(clock.now()).toBe(500);
    });
});

describe('sinonFakeClock', () => {
    it('now() reads the clock on every call', () => {
        const timers = FakeTimers.createClock(1000);
        const clock = sinonFakeClock(timers);
        expect(clock.now()).toBe(1000);
        timers.tick(50);
        expect(clock.now()).toBe(1050);
    });

    it('advance() runs the timers due in the window', async () => {
        const timers = FakeTimers.createClock(0);
        const clock = sinonFakeClock(timers);
        const cb = vi.fn<() => void>();
        timers.setTimeout(cb, 100);

        await clock.advance(milliseconds(99));
        expect(cb).not.toHaveBeenCalled();

        await clock.advance(milliseconds(1));
        expect(cb).toHaveBeenCalledTimes(1);
        expect(clock.now()).toBe(100);
    });

    it("a timer's promise settles before the next timer runs", async () => {
        const timers = FakeTimers.createClock(0);
        const clock = sinonFakeClock(timers);
        const records: string[] = [];
        timers.setTimeout(async () => {
            await Promise.resolve();
            records.push('first');
        }, 10);
        timers.setTimeout(() => {
            records.push('second');
        }, 20);

        await clock.advance(milliseconds(20));
        expect(records).toEqual(['first', 'second']);
    });

    it('the documented install() call drives a rig', async () => {
        const realSetTimeout = globalThis.setTimeout;
        const timers = FakeTimers.install({ now: 0, toFake: ['setTimeout', 'Date'] });
        try {
            const rig = createRig({ clock: sinonFakeClock(timers) });
            try {
                const fakeSetTimeout = globalThis.setTimeout;
                expect(fakeSetTimeout).not.toBe(realSetTimeout);
                const cb = vi.fn<() => void>();
                setTimeout(cb, 100);

                await rig.clock.advance(milliseconds(100));
                expect(cb).toHaveBeenCalledTimes(1);
                expect(rig.clock.now()).toBe(100);
                expect(Date.now()).toBe(100);
                expect(globalThis.setTimeout, 'advance() must not uninstall the timers').toBe(fakeSetTimeout);

                await rig.close();
                expect(globalThis.setTimeout, 'rig.close() must not uninstall the timers').toBe(fakeSetTimeout);
            } finally {
                await rig.close();
            }
        } finally {
            timers.uninstall();
        }
    });
});

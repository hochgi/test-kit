/**
 * Delta GH-33 (docs/internal/spec/deltas/GH-33-s3-serve-presigned.md)
 * → MODIFIED "Requirement: Rig lifecycle behaviour", first bullet
 *   (acceptance item 8, runtime half). The type-level half is
 *   test/types/rig-attach.test-d.ts.
 *
 * A lifecycle-only resource (`reset()` + `close()`, no `adapter` / `probe`)
 * is reset and closed exactly like an adapter.
 */
import { describe, expect, it, vi } from 'vitest';
import { createRig } from '@hochgi/test-kit';

describe('Rig.attach accepts a lifecycle-only resource', () => {
    it('a lifecycle-only resource is attached, reset and closed', async () => {
        const rig = createRig();
        const spyR = vi.fn();
        const spyC = vi.fn();
        const resource = { url: 'x', reset: spyR, close: spyC };
        try {
            const r = rig.attach(resource);
            expect(r).toBe(resource);

            await rig.reset();
            expect(spyR).toHaveBeenCalledTimes(1);

            await rig.close();
            expect(spyC).toHaveBeenCalledTimes(1);
        } finally {
            await rig.close();
        }
    });

    it('a promised resource is attached', async () => {
        const rig = createRig();
        const resource = { reset: vi.fn(), close: vi.fn() };
        try {
            const attached = await rig.attach(Promise.resolve(resource));
            expect(attached).toBe(resource);

            await rig.close();
            expect(resource.close).toHaveBeenCalledTimes(1);
        } finally {
            await rig.close();
        }
    });

    // Requirement line: "registration order for reset, reverse for close".
    it('resources and adapters reset in registration order and close in reverse', async () => {
        const rig = createRig();
        const order: string[] = [];
        const lifecycle = (name: string) => ({
            reset: () => {
                order.push(`reset ${name}`);
            },
            close: () => {
                order.push(`close ${name}`);
            },
        });
        try {
            rig.attach({ adapter: {}, probe: {}, ...lifecycle('adapter') });
            rig.attach(lifecycle('resource'));

            await rig.reset();
            await rig.close();
            expect(order).toEqual(['reset adapter', 'reset resource', 'close resource', 'close adapter']);
        } finally {
            await rig.close();
        }
    });
});

/**
 * Delta P15 → "Requirement: A data directory PGlite cannot start from fails
 * with a version hint": the two startup paths real PGlite cannot reach on
 * its own, a failure with no options at all and a version lookup that fails.
 *
 * The driver is imported by package name. Its `dist/` is workspace-linked and
 * resolves outside `node_modules`, so vitest transforms it and the mocks below
 * replace its imports. Each mock passes the real export through unless a test
 * switches it, and `afterEach` switches it back:
 *
 * - `@electric-sql/pglite` — `PGlite` is the real class, or one whose
 *   `waitReady` rejects with `boom from PGlite startup`;
 * - `node:module` — `createRequire` is the real one, or one whose require
 *   throws on `resolve('@electric-sql/pglite')`.
 *
 * Real PGlite lives in `node_modules`, so vitest does not transform it and
 * these mocks never reach its own imports.
 */
import type * as NodeModule from 'node:module';
import type * as Pglite from '@electric-sql/pglite';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { createPgliteHandle, type PgliteHandle } from '@hochgi/test-kit-pglite-driver';

const replaced = vi.hoisted(() => ({
    pgliteModule: '@electric-sql/pglite',
    /** When `true`, the driver's `PGlite` is one whose `waitReady` rejects. */
    failingPglite: false,
    /** When `true`, the driver's `createRequire(...).resolve('@electric-sql/pglite')` throws. */
    unresolvablePglite: false,
}));

// A getter, so each test chooses the class the driver constructs.
vi.mock('@electric-sql/pglite', async (importOriginal) => {
    const actual = await importOriginal<typeof Pglite>();
    class FailingPGlite {
        readonly waitReady: Promise<void> = Promise.reject(new Error('boom from PGlite startup'));
    }
    return {
        ...actual,
        get PGlite(): unknown {
            return replaced.failingPglite ? FailingPGlite : actual.PGlite;
        },
    };
});

vi.mock('node:module', async (importOriginal) => {
    const actual = await importOriginal<typeof NodeModule>();
    return {
        ...actual,
        createRequire(from: string | URL): NodeJS.Require {
            const require = actual.createRequire(from);
            if (replaced.unresolvablePglite) {
                const resolve = require.resolve;
                vi.spyOn(require, 'resolve').mockImplementation((request, options) => {
                    if (request === replaced.pgliteModule) {
                        throw new Error(`Cannot find module '${request}'`);
                    }
                    return resolve(request, options);
                });
            }
            return require;
        },
    };
});

const open: PgliteHandle[] = [];

afterEach(async () => {
    replaced.failingPglite = false;
    replaced.unresolvablePglite = false;
    await Promise.all(open.splice(0).map((handle) => handle.close()));
});

/**
 * What `start()` rejects with, or `undefined` if it resolved. A resolved
 * handle is tracked in `open` and closed in `afterEach`.
 */
async function startupError(start: () => Promise<PgliteHandle>): Promise<unknown> {
    try {
        open.push(await start());
    } catch (err) {
        return err;
    }
    return undefined;
}

describe('Requirement: A data directory PGlite cannot start from fails with a version hint', () => {
    // Characterisation: green when written. Pins the mutant of
    // `options?.loadDataDir` in packages/pglite-driver/src/index.ts
    // (`startPglite`) that survived phase 5: no other test calls
    // `createPgliteHandle()` with a startup failure and no options.
    it('Scenario: with no options at all a startup failure is not wrapped', async () => {
        replaced.failingPglite = true;

        const error = await startupError(() => createPgliteHandle());

        assert.instanceOf(error, Error, 'createPgliteHandle() must reject');
        expect(error.message).toBe('boom from PGlite startup');
    });

    // Characterisation: green when written. Pins the mutant of the
    // `try`/`catch` around the version lookup in
    // packages/pglite-driver/src/index.ts (`installedPgliteVersion`) that
    // survived phase 5: without it, the lookup's error replaces PGlite's.
    it('Scenario: an unknown pglite version still yields the hint', async () => {
        replaced.unresolvablePglite = true;

        const error = await startupError(() => createPgliteHandle({ loadDataDir: new Blob([]) }));

        assert.instanceOf(error, Error, 'createPgliteHandle({ loadDataDir: new Blob([]) }) must reject');
        expect(error.message).toContain('@electric-sql/pglite of unknown version');
        expect(error.message).toContain('same PGlite version');
        assert.instanceOf(error.cause, Error, "the rejection's cause must be PGlite's original error");
        expect(error.cause.message).toBe('PGlite failed to initialize properly');
    });
});

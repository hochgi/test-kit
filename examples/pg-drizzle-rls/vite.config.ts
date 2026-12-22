import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        name: 'example-pg-drizzle-rls',
        environment: 'node',
        globals: true,
        include: ['test/**/*.test.ts'],
        // Tests and hooks boot PGlite (Postgres compiled to WASM): a cold boot
        // takes seconds, and longer on a loaded machine.
        testTimeout: 60_000,
        hookTimeout: 60_000,
    },
});

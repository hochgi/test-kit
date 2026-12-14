import { defineConfig } from 'vitest/config';
import dts from 'vite-plugin-dts';

export default defineConfig({
    build: {
        lib: {
            entry: './src/index.ts',
            formats: ['es', 'cjs'],
            fileName: (format) => `index.${format === 'es' ? 'js' : 'cjs'}`,
        },
        rollupOptions: {
            external: [/^node:/, /^@hochgi\//, /^@electric-sql\//, /^@middle-management\//, 'sequelize'],
        },
        sourcemap: true,
        minify: false,
        target: 'node20',
    },
    plugins: [
        dts({
            rollupTypes: true,
            tsconfigPath: './tsconfig.json',
        }),
    ],
    test: {
        name: 'pg-sequelize',
        environment: 'node',
        globals: true,
        include: ['test/**/*.test.ts'],
        // Tests and hooks boot PGlite (Postgres compiled to WASM): a cold boot
        // takes seconds, and longer on a loaded machine.
        testTimeout: 60_000,
        hookTimeout: 60_000,
    },
});

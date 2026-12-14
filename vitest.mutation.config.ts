import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfigFromFile } from 'vite';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

const ALL_PACKAGE_TESTS = 'packages/*/test/**/*.test.ts';
const MYSQL = 'mysql';
const MYSQL_TEST_GLOB = `packages/${MYSQL}/test/**`;
const CORE_LAYOUT_TEST_FILES = [
    'packages/core/test/unit/rig-docs-naming.test.ts',
    'packages/core/test/unit/rig-rename-layout.test.ts',
    'packages/core/test/unit/package-graph.test.ts',
    'packages/core/test/unit/rig-public-surface.test.ts',
] as const;

type PackageManifest = {
    name?: unknown;
    private?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStrykerPackage(): string {
    const filePath = path.join(root, '.stryker-package');
    if (!existsSync(filePath)) {
        return '';
    }
    return readFileSync(filePath, 'utf8').trim();
}

function publishedPackageAliases(): Record<string, string> {
    const packagesRoot = path.join(root, 'packages');
    const aliases: Record<string, string> = {};
    for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
            continue;
        }
        const manifestPath = path.join(packagesRoot, entry.name, 'package.json');
        if (!existsSync(manifestPath)) {
            continue;
        }
        const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
        if (!isRecord(parsed)) {
            continue;
        }
        const manifest = parsed as PackageManifest;
        if (manifest.private === true || typeof manifest.name !== 'string') {
            continue;
        }
        aliases[manifest.name] = path.join(packagesRoot, entry.name, 'src/index.ts');
    }
    return aliases;
}

function mutationTestGlobs(packageName: string): { include: string[]; exclude: string[] } {
    const layoutExclude = [...CORE_LAYOUT_TEST_FILES];
    if (packageName === 'core') {
        return { include: [ALL_PACKAGE_TESTS], exclude: [...layoutExclude, MYSQL_TEST_GLOB] };
    }
    if (packageName === '') {
        return { include: [ALL_PACKAGE_TESTS], exclude: layoutExclude };
    }
    if (packageName === MYSQL) {
        return { include: [`packages/${packageName}/test/**/*.test.ts`], exclude: layoutExclude };
    }
    return {
        include: [`packages/${packageName}/test/**/*.test.ts`],
        exclude: [...layoutExclude, MYSQL_TEST_GLOB],
    };
}

type TimeoutOption = 'testTimeout' | 'hookTimeout';
type Timeouts = Partial<Record<TimeoutOption, number>>;

/** The package directories whose tests mutationTestGlobs collects for `packageName`. */
function scopedPackageDirs(packageName: string): string[] {
    if (packageName !== '' && packageName !== 'core') {
        return [packageName];
    }
    const dirs = readdirSync(path.join(root, 'packages'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    return packageName === 'core' ? dirs.filter((dir) => dir !== MYSQL) : dirs;
}

/** The timeouts `packages/<dir>/vite.config.ts` declares for its own tests. */
async function declaredTimeouts(dir: string): Promise<Timeouts> {
    const configFile = path.join(root, 'packages', dir, 'vite.config.ts');
    if (!existsSync(configFile)) {
        return {};
    }
    const env = { command: 'serve', mode: 'test' } as const;
    const loaded = await loadConfigFromFile(env, configFile, path.dirname(configFile), 'silent');
    const test = loaded?.config.test;
    return { testTimeout: test?.testTimeout, hookTimeout: test?.hookTimeout };
}

function longest(declared: readonly Timeouts[], option: TimeoutOption): number | undefined {
    const values = declared.map((timeouts) => timeouts[option]).filter((value) => value !== undefined);
    return values.length === 0 ? undefined : Math.max(...values);
}

/**
 * One flat project runs every scoped package's tests (ci-gate.md forbids a
 * projects list here), so they all share one testTimeout and hookTimeout.
 * Take the longest that a scoped package declares in its own vite.config.ts:
 * mysql keeps the time its Testcontainers start needs, and the PGlite packages
 * the time a WASM boot needs. When no scoped package declares one, it stays
 * unset and Vitest's default applies.
 */
async function scopedTimeouts(packageName: string): Promise<Timeouts> {
    const declared = await Promise.all(scopedPackageDirs(packageName).map(declaredTimeouts));
    return { testTimeout: longest(declared, 'testTimeout'), hookTimeout: longest(declared, 'hookTimeout') };
}

export default defineConfig(async () => {
    const strykerPackage = readStrykerPackage();
    const { include, exclude } = mutationTestGlobs(strykerPackage);
    const { testTimeout, hookTimeout } = await scopedTimeouts(strykerPackage);
    return {
        resolve: {
            alias: publishedPackageAliases(),
        },
        test: {
            environment: 'node',
            globals: true,
            include,
            exclude,
            testTimeout,
            hookTimeout,
            typecheck: {
                enabled: false,
            },
            // Vitest 4+ dropped `coverage.all`: without an include, files no test
            // imports vanish from coverage-final.json instead of scoring 0%, and
            // `npm run crap` stops flagging them.
            coverage: {
                include: ['packages/*/src/**/*.ts'],
            },
            server: {
                deps: {
                    inline: [/^@hochgi\//], // transform @hochgi/ workspace packages
                },
            },
        },
    };
});

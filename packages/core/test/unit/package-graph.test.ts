/**
 * Delta docs/internal/spec/deltas/P02-P03-rig-rename-2.0.0.md
 * → "Requirement: Every workspace package is version 2.0.0" and
 *   "Requirement: Core is a peer dependency of every sibling that needs it"
 * (acceptance items 4, 5, 6).
 *
 * Delta docs/internal/spec/deltas/P14-pg-drizzle.md (acceptance item 3) adds
 * packages/pg-drizzle: 14 package dirs, 12 core consumers.
 *
 * Delta docs/internal/spec/deltas/GH-33-s3-serve-presigned.md (acceptance
 * items 9 and 10) floors s3's core peer at ^2.1.0 and adds the "manifests"
 * scenario.
 *
 * Reads the manifests off disk rather than through a resolver, so a stale
 * node_modules tree cannot make this pass.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..');
const packagesDir = path.join(repoRoot, 'packages');

const CORE = '@hochgi/test-kit';
/**
 * Each sibling range is floored at the lowest minor the dependents use
 * (delta GH-30: the pg-* packages forward `loadDataDir`, which
 * pglite-driver 2.0.x silently ignores).
 */
const SIBLING_RANGES = {
    '@hochgi/test-kit-sql': '^2.0.0',
    '@hochgi/test-kit-pglite-driver': '^2.1.0',
} as const;
const SIBLINGS = Object.keys(SIBLING_RANGES) as ReadonlyArray<keyof typeof SIBLING_RANGES>;

/** The 12 packages the deltas name as consumers of core. */
const CORE_CONSUMERS = [
    'bull',
    'kafka',
    'mock',
    'mysql',
    'pg-drizzle',
    'pg-knex',
    'pg-kysely',
    'pg-sequelize',
    'redis',
    's3',
    'sql',
    'sqs',
] as const;

/**
 * Each consumer's core peer is floored at the lowest core minor its surface or
 * documented usage needs (delta GH-33: the s3 README attaches `serveS3`, which
 * needs 2.1's widened `attach`).
 */
function corePeerRange(dir: (typeof CORE_CONSUMERS)[number]): string {
    return dir === 's3' ? '^2.1.0' : '^2.0.0';
}

interface Manifest {
    readonly name?: string;
    readonly version?: string;
    readonly dependencies?: Record<string, string>;
    readonly devDependencies?: Record<string, string>;
    readonly peerDependencies?: Record<string, string>;
    readonly peerDependenciesMeta?: Record<string, { readonly optional?: boolean }>;
}

function packageDirs(): readonly string[] {
    return readdirSync(packagesDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
}

function manifest(dir: string): Manifest {
    return JSON.parse(readFileSync(path.join(packagesDir, dir, 'package.json'), 'utf8')) as Manifest;
}

const dirs = packageDirs();
const manifests = new Map(dirs.map((dir) => [dir, manifest(dir)] as const));

/**
 * The semantic guarantee is the MAJOR digit, not the exact patch. Each package
 * bumps its own patch independently in the PR that changes it, so the
 * manifests drift apart within 2.x. Asserting an exact "2.0.0" here would turn
 * main red on the next release while proving nothing extra: what stops a consumer on ^1.x auto-pulling the
 * rename is major 2, and what satisfies the siblings' ^2.0.0 peer range is any
 * 2.x. So pin the major and require a valid semver, not a frozen string.
 */
describe('Scenario: all manifests are on major 2', () => {
    it('there are 14 workspace packages under packages/', () => {
        expect(dirs).toHaveLength(14);
    });

    it.each(dirs)('packages/%s/package.json declares a 2.x version', (dir) => {
        const version = manifests.get(dir)?.version;
        expect(version, `packages/${dir} must declare a version`).toMatch(/^\d+\.\d+\.\d+$/);
        expect(version?.split('.')[0], `packages/${dir} must be on major 2`).toBe('2');
    });

    it('no package is left on a 1.x version', () => {
        const stragglers = dirs.filter((dir) => (manifests.get(dir)?.version ?? '').startsWith('1.'));
        expect(stragglers).toEqual([]);
    });
});

describe('Scenario: core is a peer, never a direct dependency', () => {
    it.each(dirs)('packages/%s does not declare @hochgi/test-kit in dependencies', (dir) => {
        expect(Object.keys(manifests.get(dir)?.dependencies ?? {})).not.toContain(CORE);
    });

    it.each(CORE_CONSUMERS.map((dir) => [dir, corePeerRange(dir)] as const))(
        'packages/%s declares @hochgi/test-kit in peerDependencies at %s',
        (dir, range) => {
            expect(manifests.get(dir)?.peerDependencies?.[CORE]).toBe(range);
        },
    );

    it('the set of packages peer-depending on core is exactly the 12 consumers', () => {
        const peers = dirs.filter((dir) => manifests.get(dir)?.peerDependencies?.[CORE] !== undefined).sort();
        expect(peers).toEqual([...CORE_CONSUMERS].sort());
    });

    it('pglite-driver declares @hochgi/test-kit nowhere', () => {
        const pglite = manifests.get('pglite-driver');
        expect(pglite?.dependencies?.[CORE]).toBeUndefined();
        expect(pglite?.peerDependencies?.[CORE]).toBeUndefined();
        expect(pglite?.devDependencies?.[CORE]).toBeUndefined();
    });
});

describe('Scenario: internal sibling ranges are floored at the minor in use', () => {
    it('every @hochgi/test-kit-sql range is ^2.0.0 and every @hochgi/test-kit-pglite-driver range is ^2.1.0', () => {
        const offenders: string[] = [];
        for (const dir of dirs) {
            const parsed = manifests.get(dir);
            for (const block of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
                for (const sibling of SIBLINGS) {
                    const range = parsed?.[block]?.[sibling];
                    if (range !== undefined && range !== SIBLING_RANGES[sibling]) {
                        offenders.push(`packages/${dir} ${block}.${sibling} = ${range}`);
                    }
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    it('the sibling ranges stay in dependencies, not peerDependencies', () => {
        const misplaced: string[] = [];
        for (const dir of dirs) {
            const parsed = manifests.get(dir);
            for (const sibling of SIBLINGS) {
                if (parsed?.peerDependencies?.[sibling] !== undefined) {
                    misplaced.push(`packages/${dir} peerDependencies.${sibling}`);
                }
            }
        }
        expect(misplaced).toEqual([]);
    });
});

/** `x.y.z` → [x, y, z]; NaN parts fail every comparison below. */
function versionParts(version: string | undefined): readonly number[] {
    return (version ?? '').split('.').map(Number);
}

/** Same major as `floor` and not below it. */
function onMajorAtLeast(version: string | undefined, floor: string): boolean {
    const [major, minor, patch] = versionParts(version);
    const [floorMajor, floorMinor, floorPatch] = versionParts(floor);
    if (major !== floorMajor) return false;
    if (minor !== floorMinor) return minor > floorMinor;
    return patch >= floorPatch;
}

/**
 * The delta names s3 2.2.0 and core 2.1.0. Following "Do not pin an exact
 * version string in a spec or a test" (core-public-api.md), this asserts the
 * release floors on major 2: a later patch must not turn main red. The
 * exact values at release time are phase 4's to check.
 */
describe('Scenario: manifests', () => {
    it('s3 is on 2.x at or above 2.2.0 with no dependencies and exactly its three peers; core is on 2.x at or above 2.1.0', () => {
        const s3 = manifests.get('s3');
        const core = manifests.get('core');
        expect(onMajorAtLeast(s3?.version, '2.2.0'), `packages/s3 version ${s3?.version}`).toBe(true);
        expect(s3?.dependencies).toBeUndefined();
        expect(Object.keys(s3?.peerDependencies ?? {}).sort()).toEqual([
            '@aws-sdk/client-s3',
            '@aws-sdk/s3-request-presigner',
            CORE,
        ]);
        expect(s3?.peerDependencies?.[CORE]).toBe('^2.1.0');
        expect(s3?.peerDependenciesMeta?.['@aws-sdk/s3-request-presigner']?.optional).toBe(true);
        expect(onMajorAtLeast(core?.version, '2.1.0'), `packages/core version ${core?.version}`).toBe(true);
    });
});

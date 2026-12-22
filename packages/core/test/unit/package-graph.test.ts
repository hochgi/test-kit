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
 * Delta P15, archived at docs/internal/archive/2026-12-22-P15-pglite-0.6/delta.md
 * (acceptance item 1), moves the five PGlite-family packages to major 3
 * ("manifests are on their family's major" replaces "all manifests are on
 * major 2"), floors the pglite-driver sibling range at ^3.0.0, and adds "The
 * PGlite family resolves one pglite 0.6 copy" and "pg-sequelize depends on
 * pg, not on pglite-pg-adapter". These requirements now live in
 * docs/internal/spec/core-public-api.md and docs/internal/spec/pglite-driver.md.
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
 * Each sibling range is a caret on the sibling's current major, floored at the
 * lowest minor the dependents use (delta P15: the driver's major moved with
 * pglite 0.6, and the pg-* packages need its pglite 0.6 handle).
 */
const SIBLING_RANGES = {
    '@hochgi/test-kit-sql': '^2.0.0',
    '@hochgi/test-kit-pglite-driver': '^3.0.0',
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
 * The PGlite family (delta P15): these five moved to major 3 together because
 * pglite 0.6 changes the database engine and the public `PGlite` type for all
 * of them at once. Every other package under packages/ stays on major 2.
 */
const PGLITE_FAMILY = ['pg-drizzle', 'pg-knex', 'pg-kysely', 'pg-sequelize', 'pglite-driver'] as const;

/** The packages that take `@electric-sql/pglite` as a regular dependency (pg-drizzle peers it instead). */
const PGLITE_DEPENDENTS = ['pglite-driver', 'pg-kysely', 'pg-knex', 'pg-sequelize'] as const;

const PGLITE = '@electric-sql/pglite';
const PGLITE_RANGE = '^0.6.3';

function familyMajor(dir: string): '2' | '3' {
    return (PGLITE_FAMILY as readonly string[]).includes(dir) ? '3' : '2';
}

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
    readonly overrides?: Record<string, unknown>;
}

interface Lockfile {
    readonly packages: Record<string, { readonly version?: string }>;
}

function readJson<T>(relativePath: string): T {
    return JSON.parse(readFileSync(path.join(repoRoot, relativePath), 'utf8')) as T;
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
 * manifests drift apart within a major. Asserting an exact "3.0.0" or "2.0.0"
 * here would turn main red on the next release while proving nothing extra:
 * what satisfies the siblings' ^2.0.0 core peer is any core 2.x, and what
 * satisfies the pg-* packages' ^3.0.0 driver range is any driver 3.x. So pin
 * each family's major and require a valid semver, not a frozen string.
 */
describe("Scenario: manifests are on their family's major", () => {
    it('there are 14 workspace packages under packages/', () => {
        expect(dirs).toHaveLength(14);
    });

    it.each(dirs.map((dir) => [dir, familyMajor(dir)] as const))(
        'packages/%s/package.json declares a %s.x version',
        (dir, major) => {
            const version = manifests.get(dir)?.version;
            expect(version, `packages/${dir} must declare a version`).toMatch(/^\d+\.\d+\.\d+$/);
            expect(version?.split('.')[0], `packages/${dir} must be on major ${major}`).toBe(major);
        },
    );

    it('the packages on major 3 are exactly the five PGlite-family packages', () => {
        const onThree = dirs.filter((dir) => manifests.get(dir)?.version?.split('.')[0] === '3');
        expect(onThree).toEqual([...PGLITE_FAMILY].sort());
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
    it('every @hochgi/test-kit-sql range is ^2.0.0 and every @hochgi/test-kit-pglite-driver range is ^3.0.0', () => {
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

/**
 * Delta P15 → "Requirement: The PGlite family resolves one pglite 0.6 copy".
 * pg-drizzle peers pglite while its own pglite-driver depends on it, so the
 * two ranges must be the same string for npm to install one copy for both.
 */
describe('Requirement: The PGlite family resolves one pglite 0.6 copy', () => {
    it('Scenario: every pglite range in the family is ^0.6.3', () => {
        for (const dir of PGLITE_DEPENDENTS) {
            const parsed = manifests.get(dir);
            expect(parsed?.dependencies?.[PGLITE], `packages/${dir} dependencies.${PGLITE}`).toBe(PGLITE_RANGE);
            expect(parsed?.peerDependencies?.[PGLITE], `packages/${dir} peerDependencies.${PGLITE}`).toBeUndefined();
        }
        const drizzle = manifests.get('pg-drizzle');
        expect(drizzle?.peerDependencies?.[PGLITE], `packages/pg-drizzle peerDependencies.${PGLITE}`).toBe(
            PGLITE_RANGE,
        );
        expect(drizzle?.devDependencies?.[PGLITE], `packages/pg-drizzle devDependencies.${PGLITE}`).toBe(PGLITE_RANGE);
        const example = readJson<Manifest>('examples/pg-drizzle-rls/package.json');
        expect(example.devDependencies?.[PGLITE], `examples/pg-drizzle-rls devDependencies.${PGLITE}`).toBe(
            PGLITE_RANGE,
        );
    });

    // Green before P15 too (both are ^0.3.2): this guards the pairing, so a
    // change that moves one range without the other turns it red.
    it("Scenario: pg-drizzle's pglite peer equals pglite-driver's pglite dependency", () => {
        const peer = manifests.get('pg-drizzle')?.peerDependencies?.[PGLITE];
        const dependency = manifests.get('pglite-driver')?.dependencies?.[PGLITE];
        expect(dependency, `packages/pglite-driver dependencies.${PGLITE}`).toBeDefined();
        expect(peer).toBe(dependency);
    });

    it('Scenario: the example links the 3.x workspace pg-drizzle', () => {
        const example = readJson<Manifest>('examples/pg-drizzle-rls/package.json');
        expect(example.dependencies?.['@hochgi/test-kit-pg-drizzle']).toBe('^3.0.0');
    });

    it("Scenario: pg-kysely's dialect admits pglite 0.6", () => {
        expect(manifests.get('pg-kysely')?.dependencies?.['kysely-pglite-dialect']).toBe('^1.5.0');
    });

    it('Scenario: the lockfile holds one pglite copy and the root does not override it', () => {
        const root = readJson<Manifest>('package.json');
        expect(root.overrides?.[PGLITE], `root overrides.${PGLITE}`).toBeUndefined();

        const lockPackages = readJson<Lockfile>('package-lock.json').packages;
        const entries = Object.keys(lockPackages).filter((key) => key.endsWith(`node_modules/${PGLITE}`));
        expect(entries).toEqual([`node_modules/${PGLITE}`]);
        const version = lockPackages[`node_modules/${PGLITE}`]?.version;
        expect(version?.startsWith('0.6.'), `lockfile node_modules/${PGLITE} version ${String(version)}`).toBe(true);
    });
});

/**
 * Delta P15 → "Requirement: pg-sequelize runs Sequelize on pg over PGlite's
 * node-postgres connection" (the manifest clause).
 */
describe("Requirement: pg-sequelize runs Sequelize on pg over PGlite's node-postgres connection (manifest)", () => {
    it('Scenario: pg-sequelize depends on pg, not on pglite-pg-adapter', () => {
        const sequelize = manifests.get('pg-sequelize');
        const ADAPTER = '@middle-management/pglite-pg-adapter';
        expect(sequelize?.dependencies?.['pg'], 'packages/pg-sequelize dependencies.pg').toBe('^8.23.1');
        expect(Object.keys(sequelize?.dependencies ?? {}), 'packages/pg-sequelize dependencies').not.toContain(ADAPTER);
        expect(Object.keys(sequelize?.peerDependencies ?? {}), 'packages/pg-sequelize peerDependencies').not.toContain(
            ADAPTER,
        );
    });
});

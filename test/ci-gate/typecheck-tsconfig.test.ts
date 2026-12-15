import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkTypecheckProject, checkWorkspaceTypecheckProjects } from './typecheck-coverage.js';
import type { Rejection, RejectionReason } from './typecheck-coverage.js';

const repoRoot = path.join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

/**
 * Each config load bundles a vite.config.ts through esbuild; the repository
 * scenario loads root vitest.config.ts and every project config it lists.
 * Vitest's 5 s default does not hold under a parallel `npm test`.
 */
const configLoadTimeout = 60_000;
const configLoadOptions = { timeout: configLoadTimeout };

/** The `test.projects` entry the fixture scenarios report their project as. */
const fixtureEntry = 'packages/fixture';

const typeTestFile = 'export {};\n';
const sourceFile = 'export const value = 1;\n';

function tsconfigIncluding(include: string[]): string {
    return `${JSON.stringify({ include })}\n`;
}

/** A root tsconfig.json over src/ only, and a file for it to find: the build config of every package here. */
const srcBuildConfig: Readonly<Record<string, string>> = {
    'tsconfig.json': tsconfigIncluding(['src/**/*.ts']),
    'src/index.ts': sourceFile,
};

/** A fixture config's `test.typecheck`; written as JSON, so the config has no imports. */
interface FixtureTypecheck {
    enabled?: boolean;
    include?: string[];
    exclude?: string[];
    tsconfig?: string;
}

/**
 * A fixture project: `files`, plus either one `vite.config.ts` with `typecheck`, or `configFiles`, the
 * `test.typecheck` of each config file by name (`undefined` writes a config that sets no typecheck, and
 * an empty map writes no config file).
 */
type FixtureProject = {
    /** Contents by path relative to the project directory. */
    files: Readonly<Record<string, string>>;
} & ({ typecheck: FixtureTypecheck } | { configFiles: Readonly<Record<string, FixtureTypecheck | undefined>> });

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const fixtureDirs: string[] = [];

afterEach(() => {
    for (const dir of fixtureDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

/** Writes `files` into a fresh directory under the OS temp dir, removed after the test; returns its real path. */
function writeFixtureDir(files: Readonly<Record<string, string>>): string {
    // os.tmpdir() can sit behind a symlink (/var -> /private/var on macOS); hand the check the real path.
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'typecheck-tsconfig-')));
    fixtureDirs.push(dir);
    for (const [relative, contents] of Object.entries(files)) {
        const abs = path.join(dir, relative);
        mkdirSync(path.dirname(abs), { recursive: true });
        writeFileSync(abs, contents);
    }
    return dir;
}

/** `project`'s files, its config files included, by path relative to the project directory. */
function projectFiles(project: FixtureProject): Record<string, string> {
    const configFiles = 'configFiles' in project ? project.configFiles : { 'vite.config.ts': project.typecheck };
    const files: Record<string, string> = { ...project.files };
    for (const [name, typecheck] of Object.entries(configFiles)) {
        files[name] = `export default ${JSON.stringify({ test: { typecheck } })};\n`;
    }
    return files;
}

/** A workspace whose root vitest.config.ts lists `projects`' keys, in order, each project in that directory. */
function writeWorkspace(projects: Readonly<Record<string, FixtureProject>>): string {
    const files: Record<string, string> = {
        'vitest.config.ts': `export default ${JSON.stringify({ test: { projects: Object.keys(projects) } })};\n`,
    };
    for (const [entry, project] of Object.entries(projects)) {
        for (const [relative, contents] of Object.entries(projectFiles(project))) {
            files[path.posix.join(entry, relative)] = contents;
        }
    }
    return writeFixtureDir(files);
}

/** Writes `project` into a fresh directory, then checks it as `fixtureEntry`. */
async function checkFixture(project: FixtureProject): Promise<Rejection | undefined> {
    return checkTypecheckProject(writeFixtureDir(projectFiles(project)), fixtureEntry);
}

/** Checks `project`, asserting it is rejected and reported by its entry, which its message names. */
async function rejectionOf(project: FixtureProject): Promise<Rejection> {
    const rejection = await checkFixture(project);
    expect(rejection, `the check must reject ${fixtureEntry}`).toBeDefined();
    if (rejection === undefined) {
        throw new Error('unreachable: rejection asserted defined');
    }
    expect(rejection.entry, 'a rejection must report its test.projects entry').toBe(fixtureEntry);
    expect(rejection.message, 'the message must name the rejected entry').toContain(fixtureEntry);
    return rejection;
}

/** Checks `project`, asserting it is not rejected. */
async function expectNotRejected(project: FixtureProject): Promise<void> {
    expect(await checkFixture(project), 'the check must not reject the project').toBe(undefined);
}

/** The `test.projects` entries root vitest.config.ts lists, in order. */
async function rootProjectEntries(): Promise<string[]> {
    const { loadConfigFromFile } = await import('vite');
    const loaded = await loadConfigFromFile(
        { command: 'serve', mode: 'test' },
        path.join(repoRoot, 'vitest.config.ts'),
        repoRoot,
        'silent',
    );
    expect(loaded, 'vitest.config.ts must load').toBeTruthy();
    const config = loaded?.config;
    const projects = isRecord(config) && isRecord(config['test']) ? config['test']['projects'] : undefined;
    expect(Array.isArray(projects), 'vitest.config.ts must set test.projects').toBe(true);
    const entries: unknown[] = Array.isArray(projects) ? projects : [];
    expect(
        entries.every((entry) => typeof entry === 'string'),
        'every test.projects entry must be a directory; inline projects are out of scope',
    ).toBe(true);
    return entries.filter((entry): entry is string => typeof entry === 'string');
}

describe('Every Vitest typecheck project compiles its type tests: the configs checked', configLoadOptions, () => {
    it('every typecheck project in the repository compiles its type tests', async () => {
        const [listed, report] = await Promise.all([rootProjectEntries(), checkWorkspaceTypecheckProjects(repoRoot)]);
        expect(report.entries, 'every root test.projects entry must be loaded and checked').toEqual(listed);
        expect(report.rejections, 'no project may be rejected').toEqual([]);
        expect(report.typecheckEntries.length, 'at least one project must enable typecheck').toBeGreaterThan(0);
    });

    it('the workspace check reports each project by its entry', async () => {
        const report = await checkWorkspaceTypecheckProjects(
            writeWorkspace({
                a: {
                    typecheck: { enabled: true, include: ['test/types/**/*.ts'] },
                    files: { 'test/types/a.test-d.ts': typeTestFile },
                },
                b: {
                    typecheck: {
                        enabled: true,
                        include: ['test/types/**/*.ts'],
                        tsconfig: './test/types/tsconfig.json',
                    },
                    files: {
                        'test/types/tsconfig.json': tsconfigIncluding(['./**/*.ts']),
                        'test/types/a.test-d.ts': typeTestFile,
                    },
                },
                // No config file: Vitest runs c on its defaults, where typecheck is off.
                c: { configFiles: {}, files: { 'src/index.ts': sourceFile } },
            }),
        );
        expect(report.entries, 'the check must walk a, b and c, in that order').toEqual(['a', 'b', 'c']);
        expect(report.typecheckEntries, 'exactly a and b enable typecheck').toEqual(['a', 'b']);
        expect(
            report.rejections.map(({ entry, reason }) => ({ entry, reason })),
            'the only rejection is a, for typecheck.tsconfig unset',
        ).toEqual([{ entry: 'a', reason: { kind: 'tsconfig-unset' } }]);
    });

    it('a vitest.config.ts beside vite.config.ts is the config checked', async () => {
        // Vitest picks vitest.config.ts first; read in its place, vite.config.ts would enable no typecheck.
        const rejection = await rejectionOf({
            configFiles: {
                'vite.config.ts': undefined,
                'vitest.config.ts': { enabled: true, include: ['test/types/**/*.ts'] },
            },
            files: { ...srcBuildConfig, 'test/types/a.test-d.ts': typeTestFile },
        });
        expect(rejection.reason).toEqual<RejectionReason>({ kind: 'tsconfig-unset' });
        expect(rejection.message, 'the message must say typecheck.tsconfig is unset').toContain('typecheck.tsconfig');
    });
});

describe('Every Vitest typecheck project compiles its type tests: checking one project', configLoadOptions, () => {
    it('a typecheck project with no typecheck.tsconfig is rejected', async () => {
        // The nearest tsconfig.json, srcBuildConfig's, must not stand in for the unset typecheck.tsconfig.
        const rejection = await rejectionOf({
            typecheck: { enabled: true, include: ['test/types/**/*.ts'] },
            files: { ...srcBuildConfig, 'test/types/a.test-d.ts': typeTestFile },
        });
        expect(rejection.reason).toEqual<RejectionReason>({ kind: 'tsconfig-unset' });
        expect(rejection.message, 'the message must say typecheck.tsconfig is unset').toContain('typecheck.tsconfig');
    });

    it('a tsconfig that leaves out a type test is rejected', async () => {
        const rejection = await rejectionOf({
            typecheck: { enabled: true, include: ['test/types/**/*.ts'], tsconfig: './tsconfig.json' },
            files: { ...srcBuildConfig, 'test/types/a.test-d.ts': typeTestFile },
        });
        expect(rejection.reason).toEqual<RejectionReason>({ kind: 'uncovered', files: ['test/types/a.test-d.ts'] });
        expect(rejection.message, 'the message must name the left-out file').toContain('test/types/a.test-d.ts');
    });

    it("an unset typecheck.include falls back to Vitest's default", async () => {
        // test/helper.ts is outside Vitest's default typecheck include, so it must not be named.
        const rejection = await rejectionOf({
            typecheck: { enabled: true, tsconfig: './tsconfig.json' },
            files: { ...srcBuildConfig, 'test/b.test-d.ts': typeTestFile, 'test/helper.ts': typeTestFile },
        });
        expect(rejection.reason).toEqual<RejectionReason>({ kind: 'uncovered', files: ['test/b.test-d.ts'] });
        expect(rejection.message, 'the message must name the left-out file').toContain('test/b.test-d.ts');
    });

    it('a typecheck.tsconfig that names no file is rejected', async () => {
        // The nearest tsconfig.json, srcBuildConfig's, must not stand in for the missing one.
        const tsconfig = './test/types/tsconfig.json';
        const rejection = await rejectionOf({
            typecheck: { enabled: true, include: ['test/types/**/*.ts'], tsconfig },
            files: { ...srcBuildConfig, 'test/types/a.test-d.ts': typeTestFile },
        });
        expect(rejection.reason).toEqual<RejectionReason>({ kind: 'tsconfig-missing', tsconfig });
        expect(rejection.message, 'the message must name the missing tsconfig').toContain(tsconfig);
    });

    it('a file the typecheck exclude matches is not counted', async () => {
        // Counted, test/legacy/c.test-d.ts would be named: the tsconfig leaves it out.
        await expectNotRejected({
            typecheck: {
                enabled: true,
                include: ['test/**/*.test-d.ts'],
                exclude: ['test/legacy/**'],
                tsconfig: './tsconfig.json',
            },
            files: {
                'tsconfig.json': tsconfigIncluding(['test/types/**/*.ts']),
                'test/types/a.test-d.ts': typeTestFile,
                'test/legacy/c.test-d.ts': typeTestFile,
            },
        });
    });

    it('a typecheck include that matches no file is rejected', async () => {
        // test/other.test-d.ts matches Vitest's default include only; a configured include replaces the default.
        const rejection = await rejectionOf({
            typecheck: { enabled: true, include: ['test/types/**/*.ts'], tsconfig: './tsconfig.json' },
            files: { ...srcBuildConfig, 'test/other.test-d.ts': typeTestFile },
        });
        expect(rejection.reason).toEqual<RejectionReason>({ kind: 'no-files' });
        expect(rejection.message, 'the message must say no file matched').toContain('matches no file');
    });

    it('a project that does not enable typecheck is not checked', async () => {
        // Checked, this project would be rejected: typecheck.tsconfig is unset.
        await expectNotRejected({
            typecheck: { include: ['test/types/**/*.ts'] },
            files: { ...srcBuildConfig, 'test/types/a.test-d.ts': typeTestFile },
        });
    });

    it('a tsconfig that covers every type test is accepted', async () => {
        // srcBuildConfig leaves test/ out; only typecheck.tsconfig may decide what is covered.
        await expectNotRejected({
            typecheck: { enabled: true, include: ['test/types/**/*.ts'], tsconfig: './test/types/tsconfig.json' },
            files: {
                ...srcBuildConfig,
                'test/types/tsconfig.json': tsconfigIncluding(['./**/*.ts']),
                'test/types/a.test-d.ts': typeTestFile,
            },
        });
    });
});

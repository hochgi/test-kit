/**
 * Repository guard: every Vitest project that enables typecheck compiles its
 * type tests. Its config sets `test.typecheck.tsconfig`, that file exists, and
 * every file the typecheck include matches is one of the tsconfig's root files.
 *
 * Spec: docs/internal/spec/deltas/typecheck-tsconfig-guard.md
 */
import { globSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { loadConfigFromFile } from 'vite';
import type { UserConfig } from 'vite';
import { configDefaults } from 'vitest/config';

/**
 * Why the check rejected a project.
 *
 * - `tsconfig-unset`: the config enables typecheck without `test.typecheck.tsconfig`.
 * - `tsconfig-missing`: `tsconfig`, as configured, names no file once resolved against the project directory.
 * - `no-files`: the typecheck include, less the typecheck exclude, matches no file.
 * - `uncovered`: `files` are the matched files the tsconfig leaves out of its root files, relative to the
 *   project directory with `/` separators.
 */
export type RejectionReason =
    | { kind: 'tsconfig-unset' }
    | { kind: 'tsconfig-missing'; tsconfig: string }
    | { kind: 'no-files' }
    | { kind: 'uncovered'; files: string[] };

/** One rejected project, reported by its root `test.projects` entry. */
export interface Rejection {
    entry: string;
    reason: RejectionReason;
    /** One line for a human, naming the entry and the reason. */
    message: string;
}

/** What loading and checking every root `test.projects` entry found. */
export interface WorkspaceTypecheckReport {
    /** Every root `test.projects` entry that was loaded and checked, in config order. */
    entries: string[];
    /** The entries whose config sets `test.typecheck.enabled` to `true`. */
    typecheckEntries: string[];
    rejections: Rejection[];
}

/**
 * The config files Vitest tries in a project directory, in order: names outer, extensions inner. Copied from
 * Vitest 5.1.2's `CONFIG_NAMES` and `CONFIG_EXTENSIONS`, which it exports only from a hashed internal chunk.
 */
const configNames = ['vitest.config', 'vite.config'];
const configExtensions = ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'];
const configFiles = configNames.flatMap((name) => configExtensions.map((extension) => name + extension));

/** A project's `test.typecheck`, with Vitest's defaults where the config leaves them unset. */
interface TypecheckOptions {
    enabled: boolean;
    include: string[];
    exclude: string[];
    /** As configured; `undefined` when Vitest passes `tsc` no `-p`. */
    tsconfig: string | undefined;
}

interface ProjectCheck {
    entry: string;
    typecheck: boolean;
    rejection: Rejection | undefined;
}

/**
 * Checks the project in `projectDir` by the config file Vitest picks there. A project with no config file,
 * or whose config does not enable typecheck, is not checked. Returns the rejection, reported as `entry`, or
 * `undefined` when the project is not rejected. Throws when `projectDir` is not an existing directory.
 */
export async function checkTypecheckProject(projectDir: string, entry: string): Promise<Rejection | undefined> {
    return (await checkProject(projectDir, entry)).rejection;
}

/** Loads root `vitest.config.ts` under `repoRoot`, then checks every directory its `test.projects` lists. */
export async function checkWorkspaceTypecheckProjects(repoRoot: string): Promise<WorkspaceTypecheckReport> {
    const entries = projectEntries(await loadConfig(path.join(repoRoot, 'vitest.config.ts')));
    const checks = await Promise.all(entries.map((entry) => checkProject(path.resolve(repoRoot, entry), entry)));
    return {
        entries,
        typecheckEntries: checks.filter((check) => check.typecheck).map((check) => check.entry),
        rejections: checks.flatMap((check) => check.rejection ?? []),
    };
}

async function checkProject(projectDir: string, entry: string): Promise<ProjectCheck> {
    const configFile = projectConfigFile(projectDir, entry);
    // With no config file, Vitest runs the directory on its defaults, where typecheck is off.
    const options = configFile === undefined ? undefined : typecheckOptions(await loadConfig(configFile));
    if (options?.enabled !== true) {
        return { entry, typecheck: false, rejection: undefined };
    }
    const reason = rejectionReason(projectDir, options);
    const rejection = reason === undefined ? undefined : { entry, reason, message: messageFor(entry, reason) };
    return { entry, typecheck: true, rejection };
}

/** The config file Vitest picks for a directory entry, as its `resolveDirectoryConfig` does; else `undefined`. */
function projectConfigFile(projectDir: string, entry: string): string | undefined {
    if (statSync(projectDir, { throwIfNoEntry: false })?.isDirectory() !== true) {
        throw new Error(
            `${entry}: ${projectDir} is not an existing directory; test.projects globs and config-file paths are out of scope`,
        );
    }
    // Vitest matches exact directory-entry names, so a case-insensitive file system does not loosen the match.
    const names = new Set(readdirSync(projectDir));
    const name = configFiles.find((file) => names.has(file));
    return name === undefined ? undefined : path.join(projectDir, name);
}

async function loadConfig(file: string): Promise<UserConfig> {
    const loaded = await loadConfigFromFile({ command: 'serve', mode: 'test' }, file, path.dirname(file), 'silent');
    if (loaded === null) {
        throw new Error(`${file} did not load`);
    }
    return loaded.config;
}

function projectEntries(rootConfig: UserConfig): string[] {
    return (rootConfig.test?.projects ?? []).map((entry, index) => {
        if (typeof entry !== 'string') {
            throw new Error(
                `vitest.config.ts test.projects[${index}] is not a directory; inline projects are out of scope`,
            );
        }
        return entry;
    });
}

function typecheckOptions(config: UserConfig): TypecheckOptions {
    const typecheck = config.test?.typecheck ?? {};
    return {
        enabled: typecheck.enabled === true,
        // A configured list replaces Vitest's default; it does not add to it.
        include: typecheck.include ?? configDefaults.typecheck.include,
        exclude: typecheck.exclude ?? configDefaults.typecheck.exclude,
        // Vitest adds `-p` only for a truthy tsconfig, so an empty string is as unset as a missing one.
        tsconfig: typecheck.tsconfig || undefined,
    };
}

/** The first reason, in spec order, to reject an enabled project; `undefined` when there is none. */
function rejectionReason(projectDir: string, options: TypecheckOptions): RejectionReason | undefined {
    if (options.tsconfig === undefined) {
        return { kind: 'tsconfig-unset' };
    }
    const tsconfigPath = path.resolve(projectDir, options.tsconfig);
    if (!isFile(tsconfigPath)) {
        return { kind: 'tsconfig-missing', tsconfig: options.tsconfig };
    }
    const matched = typecheckFiles(projectDir, options);
    if (matched.length === 0) {
        return { kind: 'no-files' };
    }
    const roots = tsconfigRootFiles(tsconfigPath);
    const files = matched.filter((file) => !roots.has(path.resolve(projectDir, file)));
    return files.length === 0 ? undefined : { kind: 'uncovered', files };
}

/**
 * The files Vitest type-checks: the include less the exclude, files only, relative to `projectDir` with `/`
 * separators, sorted. A glob-pattern `exclude` needs Node 22.14+; older Node 22 rejects the array outright.
 */
function typecheckFiles(projectDir: string, { include, exclude }: TypecheckOptions): string[] {
    return globSync(include, { cwd: projectDir, exclude })
        .map((match) => path.resolve(projectDir, match))
        .filter(isFile)
        .map((file) => path.relative(projectDir, file).split(path.sep).join('/'))
        .sort();
}

/** The tsconfig's root files as TypeScript resolves `extends`, `files`, `include` and `exclude`; absolute. */
function tsconfigRootFiles(tsconfigPath: string): Set<string> {
    const { config, error } = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
    if (error !== undefined) {
        // A tsconfig TypeScript cannot read has no root files to trust.
        throw new Error(`${tsconfigPath}: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
    }
    const parsed = ts.parseJsonConfigFileContent(config, ts.sys, path.dirname(tsconfigPath), undefined, tsconfigPath);
    // TypeScript reports `/`-separated paths; resolving them makes them compare with Node's.
    return new Set(parsed.fileNames.map((file) => path.resolve(file)));
}

function isFile(file: string): boolean {
    return statSync(file, { throwIfNoEntry: false })?.isFile() === true;
}

function messageFor(entry: string, reason: RejectionReason): string {
    switch (reason.kind) {
        case 'tsconfig-unset':
            return `${entry}: test.typecheck.tsconfig is unset, so tsc compiles the nearest tsconfig.json, not the type tests`;
        case 'tsconfig-missing':
            return `${entry}: test.typecheck.tsconfig ${reason.tsconfig} names no file`;
        case 'no-files':
            return `${entry}: the typecheck include, less its exclude, matches no file`;
        case 'uncovered':
            return `${entry}: test.typecheck.tsconfig leaves out ${reason.files.join(', ')}`;
    }
}

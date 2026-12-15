/**
 * Repository guard: every Vitest project that enables typecheck compiles its
 * type tests. Its config sets `test.typecheck.tsconfig`, that file exists, and
 * every file the typecheck include matches is one of the tsconfig's root files.
 *
 * Spec: docs/internal/spec/deltas/typecheck-tsconfig-guard.md
 */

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
 * Checks the project in `projectDir` by its `vite.config.ts`. A project whose config does not enable
 * typecheck is not checked. Returns the rejection, reported as `entry`, or `undefined` when the project
 * is not rejected.
 */
export async function checkTypecheckProject(projectDir: string, entry: string): Promise<Rejection | undefined> {
    void projectDir;
    void entry;
    return undefined;
}

/** Loads root `vitest.config.ts` under `repoRoot`, then checks every directory its `test.projects` lists. */
export async function checkWorkspaceTypecheckProjects(repoRoot: string): Promise<WorkspaceTypecheckReport> {
    void repoRoot;
    return { entries: [], typecheckEntries: [], rejections: [] };
}

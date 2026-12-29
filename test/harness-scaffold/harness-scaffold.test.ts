import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import {
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = path.join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

const requiredDirectories = [
    '.harness',
    '.harness/blinkers',
    '.claude/agents',
    '.claude/commands',
    '.claude/skills',
    '.opencode/agents',
    '.opencode/commands',
] as const;

const droppedSurfaces = ['.github/skills', '.agents/skills', '.cursor'] as const;

const agentOrder = ['spec-author', 'test-author', 'coder', 'reviewer', 'verifier'] as const;

const donorColumns = {
    'spec-author': { claude: 'opus', claude_effort: 'high', opencode: 'xai/grok-4.7', opencode_variant: 'high' },
    'test-author': { claude: 'sonnet', claude_effort: 'high', opencode: 'xai/grok-4.7', opencode_variant: 'high' },
    coder: { claude: 'sonnet', claude_effort: 'high', opencode: 'xai/grok-4.7', opencode_variant: 'high' },
    verifier: {
        claude: 'haiku',
        claude_effort: 'low',
        opencode: 'openrouter/openrouter/free',
        opencode_variant: null,
    },
    reviewer: { claude: 'opus', claude_effort: 'xhigh', opencode: 'xai/grok-4.7', opencode_variant: 'xhigh' },
} as const;

const donorReadonly = {
    'spec-author': false,
    'test-author': false,
    coder: false,
    reviewer: true,
    verifier: true,
} as const;

const donorPhase = {
    'spec-author': 1,
    'test-author': 2,
    coder: 3,
    verifier: 4,
    reviewer: 5,
} as const;

const conventionalPrograms = {
    sync: 'scripts/sync-agent-skills.sh',
    check: 'scripts/check-agent-skills.sh',
} as const;

const skillFixtureRelative = 'write-spec/SKILL.md';
const skillFixtureBody = 'canonical skill body\n';
const opencodeAgentBody =
    '---\ndescription: Spec author\nmode: subagent\nmodel: xai/grok-4.7\nvariant: high\n---\n\nOpenCode bootstrap agent.\n';
const opencodeCommandBody = '---\ndescription: spec to ship\nagent: spec-to-ship\n---\n\nOpenCode bootstrap command.\n';
const claudeAgentBody =
    '---\nname: spec-author\ndescription: Spec author\nmodel: opus\neffort: high\n---\n\nCanonical Claude agent.\n';
const disagreeingClaudeAgentBody =
    '---\nname: spec-author\ndescription: Spec author\nmodel: sonnet\neffort: high\n---\n\nCanonical Claude agent with a disagreeing model.\n';
const claudeCommandWithModelSelectionBody = `---
description: spec to ship
---

Canonical Claude command.

**Model selection.** When launching a subagent via the **Agent** tool, omit the model argument.

## After models
`;

const tempRoots: string[] = [];

afterEach(() => {
    for (const root of tempRoots.splice(0, tempRoots.length)) {
        rmSync(root, { recursive: true, force: true });
    }
});

type AgentColumns = {
    claude: string;
    claude_effort: string;
    opencode: string;
    opencode_variant: string | null;
    readonly: boolean;
    phase: number;
};

type ModelsManifest = {
    agents: Record<(typeof agentOrder)[number], AgentColumns>;
    orchestrator: { opencode: string; opencode_variant: string };
    rationale: Record<string, string>;
};

type CommandResult = {
    code: number;
    stdout: string;
    stderr: string;
};

type FileMap = Record<string, string>;

type FixtureOptions = {
    models?: ModelsManifest | Record<string, unknown> | 'omit';
    modelsExample?: ModelsManifest | Record<string, unknown> | 'omit';
    opencode?: Record<string, unknown> | 'omit';
    claudeSkills?: FileMap | 'empty';
    opencodeAgents?: FileMap;
    claudeAgents?: FileMap;
    opencodeCommands?: FileMap;
    claudeCommands?: FileMap;
    skillSymlink?: string;
    fixture?: boolean;
    corePackageJson?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readUtf8(filePath: string): string {
    return readFileSync(filePath, 'utf8');
}

function isDirectory(filePath: string): boolean {
    try {
        return lstatSync(filePath).isDirectory();
    } catch {
        return false;
    }
}

function readRootScripts(): Record<string, string> {
    const parsed: unknown = JSON.parse(readUtf8(path.join(repoRoot, 'package.json')));
    if (!isRecord(parsed) || !isRecord(parsed['scripts'])) {
        return {};
    }
    const scripts: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed['scripts'])) {
        if (typeof value === 'string') {
            scripts[key] = value;
        }
    }
    return scripts;
}

function validManifest(): ModelsManifest {
    return {
        agents: {
            'spec-author': {
                claude: 'opus',
                claude_effort: 'high',
                opencode: 'gateway/spec',
                opencode_variant: 'high',
                readonly: false,
                phase: 1,
            },
            'test-author': {
                claude: 'sonnet',
                claude_effort: 'high',
                opencode: 'gateway/test',
                opencode_variant: 'high',
                readonly: false,
                phase: 2,
            },
            coder: {
                claude: 'opus',
                claude_effort: 'high',
                opencode: 'gateway/coding',
                opencode_variant: 'high',
                readonly: false,
                phase: 3,
            },
            verifier: {
                claude: 'opus',
                claude_effort: 'low',
                opencode: 'gateway/verify',
                opencode_variant: null,
                readonly: true,
                phase: 4,
            },
            reviewer: {
                claude: 'opus',
                claude_effort: 'xhigh',
                opencode: 'gateway/review',
                opencode_variant: 'xhigh',
                readonly: true,
                phase: 5,
            },
        },
        orchestrator: { opencode: 'gateway/spec', opencode_variant: 'xhigh' },
        rationale: {
            'test-author.claude': 'Sonnet keeps test scope to the spec; Opus invents adjacent scenarios.',
        },
    };
}

function validOpencodeJson(): Record<string, unknown> {
    return {
        model: 'gateway/coding',
        agent: {
            build: { model: 'gateway/coding', variant: 'high' },
            'spec-to-ship': { model: 'gateway/spec', variant: 'xhigh' },
        },
        skills: {
            paths: ['./.claude/skills'],
        },
    };
}

function populatedClaudeAgentFiles(): FileMap {
    const files: FileMap = {};
    for (const name of agentOrder) {
        files[`${name}.md`] =
            `---\nname: ${name}\ndescription: ${name}\nmodel: ${donorColumns[name].claude}\neffort: ${donorColumns[name].claude_effort}\n---\n\nCanonical Claude agent.\n`;
    }
    return files;
}

function opencodeJsonFromManifest(manifest: ModelsManifest): Record<string, unknown> {
    const conf = validOpencodeJson();
    conf['model'] = manifest.agents.coder.opencode;
    const agent = conf['agent'];
    if (isRecord(agent)) {
        if (isRecord(agent['build'])) {
            agent['build']['model'] = manifest.agents.coder.opencode;
            agent['build']['variant'] = manifest.agents.coder.opencode_variant;
        }
        if (isRecord(agent['spec-to-ship'])) {
            agent['spec-to-ship']['model'] = manifest.orchestrator.opencode;
            agent['spec-to-ship']['variant'] = manifest.orchestrator.opencode_variant;
        }
    }
    return conf;
}

function rewriteOpencodeAgentModels(root: string, manifest: ModelsManifest): void {
    const dir = path.join(root, '.opencode/agents');
    if (!existsSync(dir)) {
        return;
    }
    for (const name of agentOrder) {
        const filePath = path.join(dir, `${name}.md`);
        if (!existsSync(filePath)) {
            continue;
        }
        writeFileSync(
            filePath,
            readUtf8(filePath).replace(/^model:\s*.+$/m, `model: ${manifest.agents[name].opencode}`),
        );
    }
}

function driftOpencodeAlias(
    root: string,
    manifest: ModelsManifest,
    agent: (typeof agentOrder)[number],
    alias: string,
): void {
    manifest.agents[agent] = { ...manifest.agents[agent], opencode: alias };
    writeRelativeFile(root, '.harness/models.json', jsonFile(manifest));
    writeRelativeFile(root, '.opencode/opencode.json', jsonFile(opencodeJsonFromManifest(manifest)));
    rewriteOpencodeAgentModels(root, manifest);
}

function emptyMarkdownDir(dir: string): Record<string, string> {
    const snapshots = mdSnapshots(dir);
    for (const name of Object.keys(snapshots)) {
        unlinkSync(path.join(dir, name));
    }
    return snapshots;
}

function emptyMarkdownDirCalledWithLivePath(source: string, relativeDir: string): boolean {
    const quoted = relativeDir.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    const join = `path\\.join\\(\\s*repoRoot\\s*,\\s*['"]${quoted}['"]\\s*\\)`;
    if (new RegExp(`emptyMarkdownDir\\(\\s*${join}`).test(source)) {
        return true;
    }
    const assignRe = new RegExp(`(?:const|let|var)\\s+([\\w$]+)\\s*=\\s*${join}\\s*;?`, 'g');
    let match: RegExpExecArray | null = assignRe.exec(source);
    while (match !== null) {
        const ident = match[1];
        const from = match.index + match[0].length;
        if (ident !== undefined && new RegExp(`emptyMarkdownDir\\(\\s*${ident}\\s*\\)`).test(source.slice(from))) {
            return true;
        }
        match = assignRe.exec(source);
    }
    return false;
}

function jsonFile(value: unknown): string {
    return `${JSON.stringify(value, null, 2)}\n`;
}

function extractScriptsPath(command: string): string | undefined {
    const match = command.match(/(?:\.\/)?(scripts\/[^\s;'"]+)/);
    return match?.[1];
}

function programRelative(kind: 'sync' | 'check'): string {
    const key = kind === 'sync' ? 'sync-agent-skills' : 'check-agent-skills';
    const command = readRootScripts()[key];
    return (command !== undefined ? extractScriptsPath(command) : undefined) ?? conventionalPrograms[kind];
}

function assertProgramExists(kind: 'sync' | 'check'): string {
    const relative = programRelative(kind);
    expect(
        existsSync(path.join(repoRoot, relative)),
        `${relative} must exist so ${kind === 'sync' ? 'sync-agent-skills' : 'check-agent-skills'} can run`,
    ).toBe(true);
    return relative;
}

function spawnResult(result: SpawnSyncReturns<string>): CommandResult {
    if (result.error !== undefined) {
        throw result.error;
    }
    return {
        code: result.status ?? 1,
        stdout: result.stdout,
        stderr: result.stderr,
    };
}

function git(cwd: string, args: string[]): CommandResult {
    return spawnResult(
        spawnSync('git', args, {
            cwd,
            encoding: 'utf8',
            env: {
                ...process.env,
                GIT_AUTHOR_NAME: 'P05',
                GIT_AUTHOR_EMAIL: 'p05@test',
                GIT_COMMITTER_NAME: 'P05',
                GIT_COMMITTER_EMAIL: 'p05@test',
            },
        }),
    );
}

function runNpm(cwd: string, scriptName: string): CommandResult {
    return spawnResult(
        spawnSync('npm', ['run', scriptName], {
            cwd,
            encoding: 'utf8',
            env: process.env,
        }),
    );
}

function runCheckScript(scriptTree: string, cwd: string): CommandResult {
    return spawnResult(
        spawnSync('bash', [path.join(scriptTree, programRelative('check'))], {
            cwd,
            encoding: 'utf8',
            env: process.env,
        }),
    );
}

function applyHarnessTreeMarkers(root: string, options: FixtureOptions): void {
    if (options.fixture !== false) {
        writeRelativeFile(root, '.harness/fixture', '');
    }
    if (options.corePackageJson === true) {
        writeRelativeFile(root, 'packages/core/package.json', jsonFile({ name: '@hochgi/test-kit', private: true }));
    }
}

function gitInitFixture(root: string): void {
    const init = git(root, ['init', '-q']);
    expect(init.code, `git init must succeed: ${init.stderr}`).toBe(0);
    const add = git(root, ['add', '-A']);
    expect(add.code, `git add must succeed: ${add.stderr}`).toBe(0);
    const commit = git(root, ['commit', '-q', '--allow-empty', '-m', 'fixture']);
    expect(commit.code, `git commit must succeed: ${commit.stderr}`).toBe(0);
}

function writeRelativeFile(root: string, relative: string, contents: string): void {
    const abs = path.join(root, relative);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, contents);
}

function writeMdTree(root: string, dir: string, files: FileMap): void {
    mkdirSync(path.join(root, dir), { recursive: true });
    for (const [relative, body] of Object.entries(files)) {
        writeRelativeFile(root, path.join(dir, relative), body);
    }
}

function listRelativeFiles(dir: string): string[] {
    if (!existsSync(dir)) {
        return [];
    }
    const out: string[] = [];
    const walk = (current: string, rel: string): void => {
        for (const entry of readdirSync(current, { withFileTypes: true })) {
            if (entry.name === '.DS_Store') {
                continue;
            }
            const nextRel = rel === '' ? entry.name : `${rel}/${entry.name}`;
            const nextAbs = path.join(current, entry.name);
            if (entry.isDirectory()) {
                walk(nextAbs, nextRel);
                continue;
            }
            if (entry.isFile() || entry.isSymbolicLink()) {
                out.push(nextRel);
            }
        }
    };
    walk(dir, '');
    out.sort();
    return out;
}

function fileBytes(dir: string, relative: string): Buffer {
    return readFileSync(path.join(dir, relative));
}

function mdSnapshots(dir: string): Record<string, string> {
    const snapshots: Record<string, string> = {};
    if (!existsSync(dir)) {
        return snapshots;
    }
    for (const name of readdirSync(dir)) {
        if (!name.endsWith('.md')) {
            continue;
        }
        snapshots[name] = readUtf8(path.join(dir, name));
    }
    return snapshots;
}

function parseJsonFile(filePath: string, label: string): unknown {
    expect(existsSync(filePath), `${label} must exist`).toBe(true);
    return JSON.parse(readUtf8(filePath));
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
    expect(isRecord(value), `${label} must be an object`).toBe(true);
    return isRecord(value) ? value : {};
}

function rationaleText(value: unknown): string {
    if (typeof value === 'string') {
        return value;
    }
    if (Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === 'string')) {
        return value.join('\n');
    }
    return '';
}

// eslint-disable-next-line complexity -- existing test helper over the published budget; extract on next touch
function createTempHarnessRepo(options: FixtureOptions = {}): string {
    const root = mkdtempSync(path.join(tmpdir(), 'p05-harness-'));
    tempRoots.push(root);

    const manifest = options.models === undefined ? validManifest() : options.models;
    const example =
        options.modelsExample === undefined
            ? manifest === 'omit'
                ? validManifest()
                : manifest
            : options.modelsExample;
    const opencode = options.opencode === undefined ? validOpencodeJson() : options.opencode;
    const claudeSkills =
        options.claudeSkills === undefined
            ? { [skillFixtureRelative]: skillFixtureBody }
            : options.claudeSkills === 'empty'
              ? {}
              : options.claudeSkills;
    const opencodeAgents = options.opencodeAgents ?? { 'spec-author.md': opencodeAgentBody };
    const claudeAgents = options.claudeAgents ?? {};
    const opencodeCommands = options.opencodeCommands ?? { 'spec-to-ship.md': opencodeCommandBody };
    const claudeCommands = options.claudeCommands ?? {};

    for (const dir of requiredDirectories) {
        mkdirSync(path.join(root, dir), { recursive: true });
    }

    if (manifest !== 'omit') {
        writeRelativeFile(root, '.harness/models.json', jsonFile(manifest));
    }
    if (example !== 'omit') {
        writeRelativeFile(root, '.harness/models.example.json', jsonFile(example));
    }
    if (opencode !== 'omit') {
        writeRelativeFile(root, '.opencode/opencode.json', jsonFile(opencode));
    }

    writeMdTree(root, '.claude/skills', claudeSkills);
    writeMdTree(root, '.opencode/agents', opencodeAgents);
    writeMdTree(root, '.claude/agents', claudeAgents);
    writeMdTree(root, '.opencode/commands', opencodeCommands);
    writeMdTree(root, '.claude/commands', claudeCommands);

    if (options.skillSymlink !== undefined) {
        const linkPath = path.join(root, '.claude/skills', options.skillSymlink);
        mkdirSync(path.dirname(linkPath), { recursive: true });
        symlinkSync(skillFixtureRelative, linkPath);
    }

    const liveScripts = path.join(repoRoot, 'scripts');
    if (existsSync(liveScripts)) {
        cpSync(liveScripts, path.join(root, 'scripts'), { recursive: true });
    }

    const live = readRootScripts();
    writeRelativeFile(
        root,
        'package.json',
        jsonFile({
            name: 'p05-harness-fixture',
            private: true,
            scripts: {
                'sync-agent-skills': live['sync-agent-skills'] ?? `bash ${conventionalPrograms.sync}`,
                'check-agent-skills': live['check-agent-skills'] ?? `bash ${conventionalPrograms.check}`,
            },
        }),
    );

    applyHarnessTreeMarkers(root, options);
    gitInitFixture(root);

    return root;
}

describe('Four harness surfaces exist', () => {
    it('required directories exist', () => {
        for (const relative of requiredDirectories) {
            expect(isDirectory(path.join(repoRoot, relative)), `${relative} must be a directory`).toBe(true);
        }
    });

    it('dropped Copilot and agents-dot surfaces are absent', () => {
        for (const relative of droppedSurfaces) {
            expect(existsSync(path.join(repoRoot, relative)), `${relative} must not exist`).toBe(false);
        }
    });
});

describe('Internal docs three-way layout', () => {
    it('packets spec and archive exist', () => {
        const docsInternal = path.join(repoRoot, 'docs/internal');
        expect(isDirectory(docsInternal), 'docs/internal must be a directory').toBe(true);
        const names = readdirSync(docsInternal, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name);
        expect(names, 'docs/internal must contain packets, spec, and archive').toEqual(
            expect.arrayContaining(['packets', 'spec', 'archive']),
        );
    });
});

describe('Model manifest is the single source of per-phase targeting', () => {
    it('five agents have the donor three columns', () => {
        const parsed = parseJsonFile(path.join(repoRoot, '.harness/models.json'), '.harness/models.json');
        const root = asRecord(parsed, '.harness/models.json');
        const agents = asRecord(root['agents'], 'agents');
        const orchestrator = asRecord(root['orchestrator'], 'orchestrator');

        expect(orchestrator['opencode'], 'orchestrator.opencode must be xai/grok-4.7').toBe('xai/grok-4.7');
        expect(orchestrator['opencode_variant'], 'orchestrator.opencode_variant must be xhigh').toBe('xhigh');

        for (const name of agentOrder) {
            const entry = asRecord(agents[name], `agents['${name}']`);
            expect(entry['claude'], `agents['${name}'].claude`).toBe(donorColumns[name].claude);
            expect(entry['claude_effort'], `agents['${name}'].claude_effort`).toBe(donorColumns[name].claude_effort);
            expect(entry['opencode'], `agents['${name}'].opencode`).toBe(donorColumns[name].opencode);
            expect(entry['opencode_variant'], `agents['${name}'].opencode_variant`).toBe(
                donorColumns[name].opencode_variant,
            );
            expect(
                typeof entry['opencode'] === 'string' && /^[a-z0-9][a-z0-9._-]*\/[^\s#]+$/.test(entry['opencode']),
                `agents['${name}'].opencode must be a <provider>/<model> id`,
            ).toBe(true);
            expect(typeof entry['readonly'] === 'boolean', `agents['${name}'].readonly must be a JSON boolean`).toBe(
                true,
            );
            expect(entry['readonly'], `agents['${name}'].readonly`).toBe(donorReadonly[name]);
            expect(entry['phase'], `agents['${name}'].phase`).toBe(donorPhase[name]);
        }
    });

    it('test-author claude pin is explained', () => {
        const parsed = parseJsonFile(path.join(repoRoot, '.harness/models.json'), '.harness/models.json');
        const root = asRecord(parsed, '.harness/models.json');
        const agents = asRecord(root['agents'], 'agents');
        const testAuthor = asRecord(agents['test-author'], "agents['test-author']");
        const rationale = asRecord(root['rationale'], 'rationale');

        expect(testAuthor['claude'], "agents['test-author'].claude must be sonnet").toBe('sonnet');
        expect(Object.keys(rationale).sort(), 'rationale must explain each Claude-tier deviation').toEqual([
            'coder.claude',
            'test-author.claude',
            'verifier.claude',
        ]);
        const text = rationaleText(rationale['test-author.claude']);
        expect(
            text.length,
            'rationale["test-author.claude"] must be a non-empty string or array of strings',
        ).toBeGreaterThan(0);
        expect(text, 'rationale must mention sonnet').toMatch(/sonnet/i);
        expect(text, 'rationale must mention the reviewer').toMatch(/reviewer/i);
    });
});

describe('Example manifest lets a clone restore models.json', () => {
    it('example matches the live manifest', () => {
        const live = asRecord(
            parseJsonFile(path.join(repoRoot, '.harness/models.json'), '.harness/models.json'),
            '.harness/models.json',
        );
        const example = asRecord(
            parseJsonFile(path.join(repoRoot, '.harness/models.example.json'), '.harness/models.example.json'),
            '.harness/models.example.json',
        );
        expect(example['agents'], 'example agents must equal live agents').toEqual(live['agents']);
        expect(example['orchestrator'], 'example orchestrator must equal live orchestrator').toEqual(
            live['orchestrator'],
        );
        expect(example['rationale'], 'example rationale must equal live rationale').toEqual(live['rationale']);
    });

    it('missing models.json fails loudly', () => {
        assertProgramExists('check');
        const root = createTempHarnessRepo({ models: 'omit' });
        const modelsPath = path.join(root, '.harness/models.json');
        expect(existsSync(modelsPath), 'fixture must omit models.json before the check').toBe(false);

        const result = runNpm(root, 'check-agent-skills');
        expect(result.code, 'check-agent-skills must exit non-zero when models.json is missing').not.toBe(0);
        expect(result.stderr, 'stderr must name .harness/models.example.json').toContain(
            '.harness/models.example.json',
        );
        expect(result.stderr, 'stderr must name .harness/models.json').toContain('.harness/models.json');
        expect(existsSync(modelsPath), 'check-agent-skills must not create models.json').toBe(false);
    });
});

describe('Sync and check are npm scripts, not git hooks', () => {
    it('both scripts are defined', () => {
        const scripts = readRootScripts();
        const sync = scripts['sync-agent-skills'];
        const check = scripts['check-agent-skills'];
        expect(sync, 'root package.json must define scripts.sync-agent-skills').toEqual(expect.any(String));
        expect(check, 'root package.json must define scripts.check-agent-skills').toEqual(expect.any(String));
        expect(extractScriptsPath(sync ?? ''), 'sync-agent-skills must invoke a path under scripts/').toEqual(
            expect.any(String),
        );
        expect(extractScriptsPath(check ?? ''), 'check-agent-skills must invoke a path under scripts/').toEqual(
            expect.any(String),
        );
    });

    it('check-agent-skills is read-only', () => {
        assertProgramExists('check');
        const root = createTempHarnessRepo();
        const result = runNpm(root, 'check-agent-skills');
        expect(result.code, `check-agent-skills must exit 0 on a consistent tree: ${result.stderr}`).toBe(0);
        const porcelain = git(root, ['status', '--porcelain']);
        expect(porcelain.code, 'git status must succeed').toBe(0);
        const tracked = porcelain.stdout.split('\n').filter((line) => line !== '' && !line.startsWith('??'));
        expect(tracked, 'check-agent-skills must not change tracked files').toEqual([]);
    });
});

describe('Skills live in the Claude canonical tree', () => {
    it('OpenCode skills path is the Claude canonical dir', () => {
        const parsed = asRecord(
            parseJsonFile(path.join(repoRoot, '.opencode/opencode.json'), '.opencode/opencode.json'),
            '.opencode/opencode.json',
        );
        const skills = asRecord(parsed['skills'], 'skills');
        expect(skills['paths'], 'skills.paths must be exactly ["./.claude/skills"]').toEqual(['./.claude/skills']);
    });
});

// eslint-disable-next-line max-lines-per-function -- existing test suite over the published budget; extract on next touch
describe('Agents and commands generate from Claude when canonical files exist', () => {
    it('populated claude agents produce a matching opencode mirror', () => {
        assertProgramExists('sync');
        assertProgramExists('check');
        const root = createTempHarnessRepo({
            claudeAgents: { 'spec-author.md': claudeAgentBody },
            opencodeAgents: {},
        });
        const sync = runNpm(root, 'sync-agent-skills');
        expect(sync.code, `sync-agent-skills must succeed: ${sync.stderr}`).toBe(0);
        expect(
            existsSync(path.join(root, '.opencode/agents/spec-author.md')),
            'sync-agent-skills must write .opencode/agents/spec-author.md',
        ).toBe(true);
        const check = runNpm(root, 'check-agent-skills');
        expect(check.code, `check-agent-skills must exit 0 after generating mirrors: ${check.stderr}`).toBe(0);
    });

    it('perturbed OpenCode agent mirror fails the check', () => {
        assertProgramExists('sync');
        assertProgramExists('check');
        const root = createTempHarnessRepo({
            claudeAgents: { 'spec-author.md': claudeAgentBody },
            opencodeAgents: {},
        });
        const sync = runNpm(root, 'sync-agent-skills');
        expect(sync.code, `sync-agent-skills must succeed: ${sync.stderr}`).toBe(0);
        const generated = path.join(root, '.opencode/agents/spec-author.md');
        expect(existsSync(generated), 'sync-agent-skills must write .opencode/agents/spec-author.md').toBe(true);
        writeFileSync(generated, `${readUtf8(generated)}\n# perturbed\n`);
        const check = runNpm(root, 'check-agent-skills');
        expect(
            check.code,
            'check-agent-skills must exit non-zero when a generated OpenCode agent mirror is edited',
        ).not.toBe(0);
    });

    it('claude agent model disagrees with the manifest', () => {
        assertProgramExists('check');
        const root = createTempHarnessRepo({
            claudeAgents: { 'spec-author.md': disagreeingClaudeAgentBody },
        });
        const result = runNpm(root, 'check-agent-skills');
        expect(
            result.code,
            'check-agent-skills must exit non-zero when the Claude model disagrees with the manifest',
        ).not.toBe(0);
    });

    it('OpenCode command aliases that disagree with the manifest fail the check', () => {
        assertProgramExists('sync');
        assertProgramExists('check');
        const manifest = validManifest();
        const root = createTempHarnessRepo({
            models: manifest,
            claudeAgents: populatedClaudeAgentFiles(),
            opencodeAgents: {},
            claudeCommands: { 'spec-to-ship.md': claudeCommandWithModelSelectionBody },
            opencodeCommands: {},
        });
        const sync = runNpm(root, 'sync-agent-skills');
        expect(sync.code, `sync-agent-skills must succeed: ${sync.stderr}`).toBe(0);

        const commandPath = path.join(root, '.opencode/commands/spec-to-ship.md');
        expect(existsSync(commandPath), 'sync-agent-skills must write .opencode/commands/spec-to-ship.md').toBe(true);
        const trackedCommand = readUtf8(commandPath);
        const driftedAlias = 'gateway/review-drifted';
        expect(
            trackedCommand.includes(driftedAlias),
            'precondition: tracked OpenCode command must not already list the drifted alias',
        ).toBe(false);
        expect(
            trackedCommand.includes(manifest.agents.reviewer.opencode),
            'precondition: tracked OpenCode command must list the live reviewer alias before the drift',
        ).toBe(true);

        driftOpencodeAlias(root, manifest, 'reviewer', driftedAlias);

        const check = runNpm(root, 'check-agent-skills');
        expect(
            check.code,
            'check-agent-skills must exit non-zero when an OpenCode command alias disagrees with the manifest',
        ).not.toBe(0);
    });
});

// eslint-disable-next-line max-lines-per-function -- existing test suite over the published budget; extract on next touch
describe('Empty Claude canonical dirs do not destroy OpenCode mirrors', () => {
    it('empty claude agents leave opencode agents in place', () => {
        assertProgramExists('sync');
        const root = createTempHarnessRepo({
            claudeAgents: {},
            opencodeAgents: { 'spec-author.md': opencodeAgentBody, 'coder.md': opencodeAgentBody },
        });
        const before = mdSnapshots(path.join(root, '.opencode/agents'));
        expect(Object.keys(before).length, 'fixture must start with OpenCode agent markdown').toBeGreaterThan(0);
        const sync = runNpm(root, 'sync-agent-skills');
        expect(sync.code, `sync-agent-skills must succeed: ${sync.stderr}`).toBe(0);
        expect(
            mdSnapshots(path.join(root, '.opencode/agents')),
            'existing .opencode/agents markdown must be unchanged',
        ).toEqual(before);
    });

    it('empty claude commands leave opencode commands in place', () => {
        assertProgramExists('sync');
        const root = createTempHarnessRepo({
            claudeCommands: {},
            opencodeCommands: { 'spec-to-ship.md': opencodeCommandBody },
        });
        const before = mdSnapshots(path.join(root, '.opencode/commands'));
        expect(Object.keys(before).length, 'fixture must start with OpenCode command markdown').toBeGreaterThan(0);
        const sync = runNpm(root, 'sync-agent-skills');
        expect(sync.code, `sync-agent-skills must succeed: ${sync.stderr}`).toBe(0);
        expect(
            mdSnapshots(path.join(root, '.opencode/commands')),
            'existing .opencode/commands markdown must be unchanged',
        ).toEqual(before);
    });

    it('check passes with empty claude agents and commands', () => {
        assertProgramExists('check');
        const root = createTempHarnessRepo({
            claudeAgents: {},
            claudeCommands: {},
        });
        const result = runNpm(root, 'check-agent-skills');
        expect(
            result.code,
            `check-agent-skills must exit 0 when Claude agents and commands are empty: ${result.stderr}`,
        ).toBe(0);
    });

    it('live canonical Claude trees are populated', () => {
        const agentDir = path.join(repoRoot, '.claude/agents');
        const commandDir = path.join(repoRoot, '.claude/commands');
        const agentMd = existsSync(agentDir) ? readdirSync(agentDir).filter((name) => name.endsWith('.md')) : [];
        const commandMd = existsSync(commandDir) ? readdirSync(commandDir).filter((name) => name.endsWith('.md')) : [];
        expect(agentMd.length, '.claude/agents must contain at least one *.md').toBeGreaterThan(0);
        expect(commandMd.length, '.claude/commands must contain at least one *.md').toBeGreaterThan(0);
    });

    it('empty canonical agents on a live-classified tree fail the check', () => {
        assertProgramExists('sync');
        assertProgramExists('check');
        const root = createTempHarnessRepo({
            fixture: false,
            claudeAgents: {},
            claudeCommands: { 'spec-to-ship.md': claudeCommandWithModelSelectionBody },
            opencodeCommands: {},
        });
        const sync = runNpm(root, 'sync-agent-skills');
        expect(sync.code, `sync-agent-skills must succeed: ${sync.stderr}`).toBe(0);
        expect(Object.keys(mdSnapshots(path.join(root, '.claude/agents'))), '.claude/agents must have no *.md').toEqual(
            [],
        );
        expect(
            Object.keys(mdSnapshots(path.join(root, '.claude/commands'))).length,
            '.claude/commands must contain at least one *.md',
        ).toBeGreaterThan(0);

        const result = runNpm(root, 'check-agent-skills');
        expect(
            result.code,
            'check-agent-skills must exit non-zero when a live-classified tree has no .claude/agents/*.md',
        ).not.toBe(0);
    });

    it('empty canonical commands on a live-classified tree fail the check', () => {
        assertProgramExists('sync');
        assertProgramExists('check');
        const root = createTempHarnessRepo({
            fixture: false,
            claudeAgents: { 'spec-author.md': claudeAgentBody },
            opencodeAgents: {},
            claudeCommands: {},
        });
        const sync = runNpm(root, 'sync-agent-skills');
        expect(sync.code, `sync-agent-skills must succeed: ${sync.stderr}`).toBe(0);
        expect(
            Object.keys(mdSnapshots(path.join(root, '.claude/commands'))),
            '.claude/commands must have no *.md',
        ).toEqual([]);
        expect(
            Object.keys(mdSnapshots(path.join(root, '.claude/agents'))).length,
            '.claude/agents must contain at least one *.md',
        ).toBeGreaterThan(0);

        const result = runNpm(root, 'check-agent-skills');
        expect(
            result.code,
            'check-agent-skills must exit non-zero when a live-classified tree has no .claude/commands/*.md',
        ).not.toBe(0);
    });

    it('check-agent-skills compares the live mirrors', () => {
        assertProgramExists('check');
        const result = runNpm(repoRoot, 'check-agent-skills');
        expect(result.code, `check-agent-skills must exit 0 on the live tree: ${result.stderr}`).toBe(0);
    });
});

describe('Harness-scaffold tests do not empty live Claude canonical dirs', () => {
    it('empty-canonical coverage does not unlink live agents markdown', () => {
        const source = readUtf8(path.join(repoRoot, 'test/harness-scaffold/harness-scaffold.test.ts'));
        expect(
            emptyMarkdownDirCalledWithLivePath(source, '.claude/agents'),
            "must not pass path.join(repoRoot, '.claude/agents') to emptyMarkdownDir",
        ).toBe(false);
    });

    it('empty-canonical coverage does not unlink live commands markdown', () => {
        const source = readUtf8(path.join(repoRoot, 'test/harness-scaffold/harness-scaffold.test.ts'));
        expect(
            emptyMarkdownDirCalledWithLivePath(source, '.claude/commands'),
            "must not pass path.join(repoRoot, '.claude/commands') to emptyMarkdownDir",
        ).toBe(false);
    });
});

describe('Live vs fixture classification is an explicit marker on the tree under check', () => {
    it('live working tree does not contain the fixture marker', () => {
        expect(
            existsSync(path.join(repoRoot, '.harness/fixture')),
            'live working tree must not contain .harness/fixture',
        ).toBe(false);
    });

    it('a fixture containing packages/core/package.json is still a fixture', () => {
        assertProgramExists('check');
        const root = createTempHarnessRepo({
            corePackageJson: true,
            claudeAgents: {},
            claudeCommands: {},
        });
        expect(existsSync(path.join(root, '.harness/fixture')), 'tree must contain .harness/fixture').toBe(true);
        expect(
            existsSync(path.join(root, 'packages/core/package.json')),
            'tree must contain packages/core/package.json',
        ).toBe(true);
        expect(Object.keys(mdSnapshots(path.join(root, '.claude/agents'))), '.claude/agents must have no *.md').toEqual(
            [],
        );
        expect(
            Object.keys(mdSnapshots(path.join(root, '.claude/commands'))),
            '.claude/commands must have no *.md',
        ).toEqual([]);

        const result = runNpm(root, 'check-agent-skills');
        expect(
            result.code,
            `check-agent-skills must exit 0 on a fixture that also has packages/core/package.json: ${result.stderr}`,
        ).toBe(0);
    });

    it('a live-classified tree without packages/core/package.json is still live', () => {
        assertProgramExists('check');
        const root = createTempHarnessRepo({ fixture: false, claudeAgents: {} });
        expect(existsSync(path.join(root, '.harness/fixture')), 'tree must not contain .harness/fixture').toBe(false);
        expect(
            existsSync(path.join(root, 'packages/core/package.json')),
            'tree must not contain packages/core/package.json',
        ).toBe(false);
        emptyMarkdownDir(path.join(root, '.claude/agents'));

        const result = runNpm(root, 'check-agent-skills');
        expect(
            result.code,
            'check-agent-skills must exit non-zero on a live-classified tree that has no packages/core/package.json',
        ).not.toBe(0);
    });

    it("check-agent-skills checks the invoked script's tree, not cwd's git root", () => {
        assertProgramExists('check');
        const drifted = validOpencodeJson();
        drifted['skills'] = { paths: ['./.cursor/skills'] };
        const fixture = createTempHarnessRepo({ opencode: drifted });
        const skills = asRecord(
            asRecord(parseJsonFile(path.join(fixture, '.opencode/opencode.json'), 'fixture opencode.json'), 'opencode')[
                'skills'
            ],
            'skills',
        );
        expect(skills['paths'], 'precondition: fixture skills.paths must disagree with the canonical dir').toEqual([
            './.cursor/skills',
        ]);

        const result = runCheckScript(fixture, repoRoot);
        expect(
            result.code,
            "check-agent-skills must exit non-zero for the invoked fixture's drifted skills even when cwd is the live repository",
        ).not.toBe(0);
    });
});

describe('OpenCode config tracks the manifest', () => {
    it('opencode.json models match the manifest', () => {
        const parsed = asRecord(
            parseJsonFile(path.join(repoRoot, '.opencode/opencode.json'), '.opencode/opencode.json'),
            '.opencode/opencode.json',
        );
        const agent = asRecord(parsed['agent'], 'agent');
        const build = asRecord(agent['build'], 'agent.build');
        const specToShip = asRecord(agent['spec-to-ship'], 'agent["spec-to-ship"]');
        expect(parsed['model'], 'opencode.json model must be xai/grok-4.7').toBe('xai/grok-4.7');
        expect(build['model'], 'agent.build.model must be xai/grok-4.7').toBe('xai/grok-4.7');
        expect(specToShip['model'], 'agent["spec-to-ship"].model must be xai/grok-4.7').toBe('xai/grok-4.7');
        expect(build['variant'], 'agent.build.variant must be high').toBe('high');
        expect(specToShip['variant'], 'agent["spec-to-ship"].variant must be xhigh').toBe('xhigh');
        const provider = asRecord(asRecord(parsed['provider'], 'provider')['xai'], 'provider.xai');
        const grok = asRecord(asRecord(provider['models'], 'provider.xai.models')['grok-4.7'], 'grok-4.7');
        expect(Object.keys(asRecord(grok['variants'], 'grok-4.7.variants')), 'grok-4.7 must declare xhigh').toContain(
            'xhigh',
        );
    });

    it('generated OpenCode agents carry the variant', () => {
        for (const name of agentOrder) {
            const content = readUtf8(path.join(repoRoot, '.opencode/agents', `${name}.md`));
            const frontmatter = content.split('---')[1] ?? '';
            const variant = donorColumns[name].opencode_variant;
            expect(frontmatter, `.opencode/agents/${name}.md model`).toContain(`model: ${donorColumns[name].opencode}`);
            if (variant === null) {
                expect(frontmatter, `.opencode/agents/${name}.md must omit variant`).not.toMatch(/^variant:/m);
            } else {
                expect(frontmatter, `.opencode/agents/${name}.md variant`).toMatch(
                    new RegExp(`^variant: ${variant}$`, 'm'),
                );
            }
        }
    });

    it('opencode.json variant drift fails the check', () => {
        assertProgramExists('check');
        const drifted = validOpencodeJson();
        drifted['agent'] = {
            build: { model: 'gateway/coding', variant: 'xhigh' },
            'spec-to-ship': { model: 'gateway/spec', variant: 'high' },
        };
        const root = createTempHarnessRepo({ opencode: drifted });
        const result = runNpm(root, 'check-agent-skills');
        expect(result.code, 'check-agent-skills must exit non-zero when opencode.json variant drifts').not.toBe(0);
    });

    it('opencode.json drift fails the check', () => {
        assertProgramExists('check');
        const drifted = validOpencodeJson();
        drifted['model'] = 'gateway/spec';
        const root = createTempHarnessRepo({ opencode: drifted });
        const result = runNpm(root, 'check-agent-skills');
        expect(result.code, 'check-agent-skills must exit non-zero when opencode.json model drifts').not.toBe(0);
    });
});

describe('Manifest validation is fail-closed', () => {
    it('string readonly fails validation', () => {
        assertProgramExists('check');
        const base = validManifest();
        const manifest: Record<string, unknown> = {
            agents: {
                'spec-author': base.agents['spec-author'],
                'test-author': base.agents['test-author'],
                coder: {
                    claude: base.agents.coder.claude,
                    claude_effort: base.agents.coder.claude_effort,
                    opencode: base.agents.coder.opencode,
                    opencode_variant: base.agents.coder.opencode_variant,
                    readonly: 'false',
                    phase: base.agents.coder.phase,
                },
                reviewer: base.agents.reviewer,
                verifier: base.agents.verifier,
            },
            orchestrator: base.orchestrator,
            rationale: base.rationale,
        };
        const root = createTempHarnessRepo({ models: manifest });
        const result = runNpm(root, 'check-agent-skills');
        expect(result.code, 'check-agent-skills must exit non-zero when readonly is a string').not.toBe(0);
    });

    it('unexplained claude deviation fails validation', () => {
        assertProgramExists('check');
        const manifest = validManifest();
        manifest.agents.coder = { ...manifest.agents.coder, claude: 'sonnet' };
        const root = createTempHarnessRepo({ models: manifest });
        const result = runNpm(root, 'check-agent-skills');
        expect(
            result.code,
            'check-agent-skills must exit non-zero when coder.claude differs without a rationale entry',
        ).not.toBe(0);
    });

    it('missing orchestrator variant fails validation', () => {
        assertProgramExists('check');
        const manifest = validManifest();
        const root = createTempHarnessRepo({
            models: { ...manifest, orchestrator: { opencode: manifest.orchestrator.opencode } },
        });
        const result = runNpm(root, 'check-agent-skills');
        expect(result.code, 'check-agent-skills must exit non-zero without orchestrator.opencode_variant').not.toBe(0);
    });

    it('a #variant suffix on an opencode id fails validation', () => {
        assertProgramExists('check');
        const manifest = validManifest();
        manifest.agents.coder = { ...manifest.agents.coder, opencode: 'gateway/coding#xhigh' };
        const root = createTempHarnessRepo({ models: manifest });
        const result = runNpm(root, 'check-agent-skills');
        expect(result.code, 'check-agent-skills must exit non-zero for a #variant opencode id').not.toBe(0);
    });

    it('symlink under canonical skills fails the check', () => {
        assertProgramExists('check');
        const root = createTempHarnessRepo({ skillSymlink: 'linked-skill.md' });
        const result = runNpm(root, 'check-agent-skills');
        expect(result.code, 'check-agent-skills must exit non-zero when .claude/skills contains a symlink').not.toBe(0);
    });
});

describe('New TypeScript for this capability is on the root test and format paths', () => {
    it('harness-scaffold tests are in the Vitest workspace', () => {
        const configPath = path.join(repoRoot, 'vitest.config.ts');
        expect(existsSync(configPath), 'vitest.config.ts must exist').toBe(true);
        const config = readUtf8(configPath);
        expect(config.includes('test.projects'), 'vitest.config.ts must contain test.projects').toBe(true);
        expect(
            config.includes('test/harness-scaffold'),
            'vitest.config.ts test.projects must include a project that picks up test/harness-scaffold',
        ).toBe(true);
    });

    it('harness-scaffold TypeScript is format-checked', () => {
        const formatCheck = readRootScripts()['format:check'];
        expect(formatCheck, 'root package.json must define scripts.format:check').toEqual(expect.any(String));
        const covers =
            (formatCheck ?? '').includes('test/**/*.ts') || (formatCheck ?? '').includes('test/harness-scaffold');
        expect(covers, 'format:check glob must cover test/harness-scaffold TypeScript').toBe(true);
    });
});

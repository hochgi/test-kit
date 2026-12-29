---
name: spec-to-ship
description: >-
  Orchestrator overview of the 5-phase delivery pipeline for @hochgi/test-kit:
  spec-author → test-author → coder → verifier → reviewer, run gate-free. Use as
  the entry point when starting ANY non-trivial change, and to understand how the
  /spec-to-ship command, the five agents and the phase skills fit together.
---

# spec-to-ship — the pipeline

The delivery workflow for every non-trivial change in `@hochgi/test-kit`. It
exists because plausible-looking-but-wrong code is the dominant failure mode in
agent-driven development. The loop kills it by forcing the spec before tests,
tests before code, a mechanical verify before the review that judges it, and by never letting
the agent that produced an artifact be the agent that signs it off.

**Context is handed off through artifacts, not chat history.** Each phase's output
— the spec delta, the red suite, the diff, the review — is the durable interface
to the next phase. Write for the next agent, which does not share your context.

## Packet first for adapters

A new domain package or an extension of an existing probe is shaped by
`/add-adapter` **before** this pipeline starts. That command writes the packet
and stops. This skill does not ask the add-adapter question set. Hand
`/spec-to-ship` a packet path (or a ticket that is not adapter work).

## The five phases

```
PHASE 1 — SPEC          spec-author    main thread, may ask the user
  packet/ticket → a spec DELTA against docs/internal/spec/<capability>.md
  skill: write-spec
        │  verify the artifact, then continue
PHASE 2 — RED           test-author    delegated
  one Vitest test per scenario + compiling stubs that FAIL meaningfully
  skill: write-failing-tests
        │  confirm the red bar yourself
PHASE 3 — GREEN         coder          delegated
  implement until green; format/lint/typecheck/build/test all clean
  skill: code-to-green
        │  re-run the gate yourself, never trust
PHASE 4 — VERIFY        verifier       delegated, READ-ONLY, mechanical
  gate + CRAP + mutation, exit codes only; no judgment
  skill: verify-changes
        │  survivors → test-author; check/CRAP → coder; zero mutants → orchestrator
PHASE 5 — REVIEW        reviewer       delegated, READ-ONLY
  spec conformance, public-API consistency, docs-match-code, regressions,
  and every verification escape the verifier listed
  skill: review-changes
        │  must-fixes → coder / test-author / spec-author, then verify again
        │
   PR → CI + review → fix → threads clean → STOP
        human squash-merges onto main
        then FOLD THE DELTA → ARCHIVE (follow-up PR on updated main)
```

## Why 4 and 5 are separate, and read-only

Phase 3's goal is *make it green*. An agent inside that goal, asked whether a
suppression is legitimate, is deciding inside a bias toward allowing it. Phase 4
is a gate: it runs the commands and reports exit codes, and it is not allowed to
decide that a failure is fine. Phase 5 has no goal of making anything green and
cannot write production code, so it judges the escapes that made the gate pass.
That is the whole of "nobody grades their own homework", and it is the one part of
this pipeline that must not be collapsed to save a step. Do not launch phase 5
until phase 4 has exited 0.

## Phase 4 runs coverage quality

Phase 4 verifies that green is *real* by re-running the gate and that green
*means something* by running `npm run test:mutation:changed` and
`npm run crap:changed`. Those scripts are not a step of `check`. A zero-mutant
Stryker success is a defect. The verifier does not judge survivors or
suppressions. Coder and reviewer still do not run those scripts. See
`verify-changes` and `mutation-testing`.

## Autonomy: no human gates

Run 1 → 2 → 3 → 4 → 5, fix findings, open the PR,
iterate review. Do not merge or archive until the PR is on `main`. Do not stop
to ask whether to proceed between phases and do not present finished work for
approval.

**Resolve yourself, silently:** anything that does not change observable
behaviour — naming, decomposition, internal types, test structure, file layout.

**When a decision does change behaviour**, walk the ladder: the source
(`packages/*/src`) → precedent in a sibling package → only what was explicitly
requested (the `RD-*` ticket) → ask. Record the rung in the spec.

## What replaces the gates

- **Never trust a phase's self-report.** Re-run the tests, typecheck, lint and
  build yourself after every phase. A subagent claiming green is a hypothesis.
- **Audit every suppression.** A justification naming a condition that only holds
  for the tested inputs is a masked defect until proven otherwise. The reviewer
  inspects justification and named diagnostic, from the list the verifier pasted.
  Neither mutates the tree.
- **A phase that reports a problem honestly is doing its job.** Fix the finding;
  do not wave it through to keep momentum.

Harness markdown under `.claude/`, `.opencode/`, and `.harness/` is not format-checked or linted by
`npm run check` (that script is TypeScript-focused).
Changes there (`.claude/**`, `.opencode/**`, `.harness/**`) still run the full
`check` job in CI, because every pull request does. That job's `npm test`
includes the suites that invoke `check-agent-skills`. Do not invent a markdown
or frontmatter linter.

## PR loop

After the five phases, open a PR against `main` on remote `origin`, then wait
for CI and review.
Triage findings with `pr-review-style`. Iterate until every thread is
addressed, then **stop**. Do not merge or archive while the PR is open.

## When NOT to run the pipeline

Typo fixes, doc-only PRs, mechanical refactors with no observable delta, and
dependency bumps **skip it** — ship a small PR with a one-line scope note.

## References

- Command: `.claude/commands/spec-to-ship.md`
- Agents: `.claude/agents/{spec-author,test-author,coder,reviewer,verifier}.md`
- Phase skills: `write-spec`, `write-failing-tests`, `code-to-green`,
  `review-changes`, `verify-changes`
- Vocabulary and the 13 Design Rules: `docs/concepts.md`

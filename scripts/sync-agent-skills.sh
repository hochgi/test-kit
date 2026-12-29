#!/usr/bin/env bash
# Generate the OpenCode mirrors from the Claude canonical trees.
#
#   * skills   — .claude/skills is canonical. OpenCode reads it in place
#                (skills.paths in .opencode/opencode.json). There is no second copy.
#   * agents   — .claude/agents is canonical -> .opencode/agents
#   * commands — .claude/commands is canonical -> .opencode/commands
#
# Generated directories must NEVER be edited by hand. Edit the canonical copy,
# rerun this script, and commit the generated copy.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=scripts/agent-sync-lib.sh
. "$ROOT/scripts/agent-sync-lib.sh"
assert_harness_manifest_present

usage() {
  echo "Usage: $0 [-h]"
  echo ""
  echo "Generates OpenCode agent and command mirrors from the Claude canonical trees."
  echo ""
  echo "  skills:   .claude/skills (canonical; OpenCode reads it in place)"
  echo "  agents:   .claude/agents (canonical) -> .opencode/agents"
  echo "  commands: .claude/commands (canonical) -> .opencode/commands"
  echo ""
  echo "Options:"
  echo "  -h, --help      Show this help message."
}

for arg in "$@"; do
  case "$arg" in
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      usage >&2
      exit 1
      ;;
  esac
done

# --- preflight ---------------------------------------------------------------
# EVERY precondition is checked before the FIRST write. A missing agents dir
# used to abort after a mirror had already been replaced.
if [ ! -d "$ROOT/$SKILLS_CLAUDE_DIR" ]; then
  echo "Error: skills directory does not exist: $SKILLS_CLAUDE_DIR" >&2
  echo "Create it and add SKILL.md files before syncing." >&2
  exit 1
fi
if [ ! -d "$ROOT/$AGENTS_CLAUDE_DIR" ]; then
  echo "Error: agents source directory does not exist: $AGENTS_CLAUDE_DIR" >&2
  exit 1
fi
if [ ! -d "$ROOT/$COMMANDS_CLAUDE_DIR" ]; then
  echo "Error: commands source directory does not exist: $COMMANDS_CLAUDE_DIR" >&2
  exit 1
fi
assert_no_symlinks "$ROOT/$SKILLS_CLAUDE_DIR"
assert_no_symlinks "$ROOT/$AGENTS_CLAUDE_DIR"
assert_no_symlinks "$ROOT/$COMMANDS_CLAUDE_DIR"
harness_validate
assert_opencode_config "$ROOT/.opencode/opencode.json"
for agent_file in "$ROOT/$AGENTS_CLAUDE_DIR"/*.md; do
  [ -e "$agent_file" ] || continue
  agent_name="$(basename "$agent_file" .md)"
  for column in claude opencode claude_effort; do
    if ! agent_model "$agent_name" "$column" >/dev/null; then
      echo "Error: $AGENTS_CLAUDE_DIR/$agent_name.md has no '$column' entry in ${HARNESS_MANIFEST#$ROOT/}" >&2
      exit 1
    fi
  done
  if ! agent_opencode_variant "$agent_name" >/dev/null; then
    echo "Error: $AGENTS_CLAUDE_DIR/$agent_name.md has no 'opencode_variant' entry in ${HARNESS_MANIFEST#$ROOT/}" >&2
    exit 1
  fi
done

echo "== skills =="
echo "Canonical: $SKILLS_CLAUDE_DIR (OpenCode reads it in place; nothing to copy)"

echo "== agents =="
echo "Source: $AGENTS_CLAUDE_DIR"
if has_canonical_md "$ROOT/$AGENTS_CLAUDE_DIR"; then
  generate_opencode_agents "$ROOT/$AGENTS_OPENCODE_DIR" "$ROOT/$AGENTS_CLAUDE_DIR"
  echo "  Generated -> $AGENTS_OPENCODE_DIR (frontmatter translated to OpenCode schema)"
else
  echo "  Skipping generation: no *.md in $AGENTS_CLAUDE_DIR (leaving existing OpenCode agents in place)"
fi

echo "== commands =="
echo "Source: $COMMANDS_CLAUDE_DIR"
if has_canonical_md "$ROOT/$COMMANDS_CLAUDE_DIR"; then
  generate_opencode_commands "$ROOT/$COMMANDS_OPENCODE_DIR" "$ROOT/$COMMANDS_CLAUDE_DIR"
  echo "  Generated -> $COMMANDS_OPENCODE_DIR"
else
  echo "  Skipping generation: no *.md in $COMMANDS_CLAUDE_DIR (leaving existing OpenCode commands in place)"
fi

echo ""
echo "Done. Review with 'git diff' and commit when ready."

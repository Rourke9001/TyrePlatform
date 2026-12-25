#!/usr/bin/env bash
# Runs the comment check on the file that was just edited. Exit 2 hands the
# findings back while the edit is still in hand, the one point where a style
# rule reliably changes what gets written (docs/comments.md).
set -uo pipefail
file=$(jq -r '.tool_input.file_path // empty' 2>/dev/null) || exit 0
[[ -z "$file" || ! -f "$file" ]] && exit 0
# The standard binds this repo, not scratch files elsewhere on the machine.
[[ "${file//\\//}" == "${CLAUDE_PROJECT_DIR//\\//}"/* ]] || exit 0
command -v node >/dev/null 2>&1 || exit 0
cd "$CLAUDE_PROJECT_DIR" || exit 0
# A comment the branch touched is also judged for IDs and length. Without
# origin/develop there is no branch to compare, so only the tree-wide rules run.
since=()
git rev-parse -q --verify origin/develop >/dev/null 2>&1 && since=(--since origin/develop)
if ! out=$(node scripts/check-comment-style.mjs "${since[@]}" "$file" 2>&1); then
  printf '%s\n' "$out" >&2
  exit 2
fi
exit 0

#!/usr/bin/env bash
set -uo pipefail
file=$(jq -r '.tool_input.file_path // empty' 2>/dev/null) || exit 0
[[ -z "$file" || ! -f "$file" ]] && exit 0
[[ "${file//\\//}" == "${CLAUDE_PROJECT_DIR//\\//}"/* ]] || exit 0
command -v node >/dev/null 2>&1 || exit 0
cd "$CLAUDE_PROJECT_DIR" || exit 0
since=()
git rev-parse -q --verify origin/develop >/dev/null 2>&1 && since=(--since origin/develop)
if ! out=$(node scripts/check-comment-style.mjs "${since[@]}" "$file" 2>&1); then
  printf '%s\n' "$out" >&2
  exit 2
fi
exit 0

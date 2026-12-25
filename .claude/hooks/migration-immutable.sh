#!/usr/bin/env bash
set -uo pipefail
file=$(jq -r '.tool_input.file_path // empty' 2>/dev/null) || exit 0
[[ -z "$file" ]] && exit 0

root="${CLAUDE_PROJECT_DIR:-}"
[[ -z "$root" ]] && exit 0
norm="${file//\\//}"
root="${root//\\//}"
[[ "$norm" == "$root"/* ]] || exit 0
rel="${norm#"$root"/}"
[[ "$rel" == db/migrations/* ]] || exit 0

ref=origin/develop
git -C "$root" rev-parse --verify --quiet "$ref" >/dev/null 2>&1 || ref=HEAD
git -C "$root" cat-file -e "$ref:$rel" 2>/dev/null || exit 0

next=$(printf '%06d' "$(( 10#$(ls "$root"/db/migrations/*.up.sql 2>/dev/null | sed -E 's#.*/([0-9]+)_.*#\1#' | sort -n | tail -1) + 1 ))" 2>/dev/null)
cat >&2 <<EOF
Blocked: $rel is already on $ref, which means it has been applied. golang-migrate
will not re-run it, so this edit would only reach databases built from scratch.

Write a new pair instead, up and down. The next free number is ${next:-<check db/migrations>}.

To reverse something, the new pair's up file undoes it. Never edit the pair that
added it. db/CLAUDE.md, A migration: never edit one that is on develop.
EOF
exit 2

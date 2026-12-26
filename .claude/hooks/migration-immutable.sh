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
merged=$(git -C "$root" rev-parse --verify --quiet "$ref:$rel") || exit 0
grep -qE "^[0-9a-f]+  ${rel##*/}  replaces $merged"$'\r?$' "$root/db/migrations.sum" 2>/dev/null && exit 0

next=$(printf '%06d' "$(( 10#$(ls "$root"/db/migrations/*.up.sql 2>/dev/null | sed -E 's#.*/([0-9]+)_.*#\1#' | sort -n | tail -1) + 1 ))" 2>/dev/null)
cat >&2 <<EOF
Blocked: $rel is already on $ref, which means it has been applied. golang-migrate
will not re-run it, so this edit would only reach databases built from scratch.

To change a function or view, edit db/routines/<name>.sql and run
make db-migration N=short_name. For anything else, also to undo something, write a new
migration. The next free number is ${next:-<check db/migrations>}. db/CLAUDE.md, A migration.

If this one failed on staging: docs/runbooks/environment-release.md, When a migrate fails.
EOF
exit 2

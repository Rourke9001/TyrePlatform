#!/usr/bin/env bash
# Checks a pull request's migrations against the image that will serve while
# they land (TYRE-508, ADR-0028; spec:
# docs/superpowers/specs/2026-12-13-migration-old-image-check-design.md).
#
# usage: migration-compat.sh SUBCOMMAND ...
#   added BASE_SHA HEAD_SHA   the numbers of the migration files a PR adds
# Exit 0 passes, 1 refuses or fails with one ::error:: line, 2 is usage.
set -euo pipefail

usage() {
  echo "usage: $0 added BASE_SHA HEAD_SHA" >&2
  exit 2
}

cmd_added() {
  [ "$#" -eq 2 ] || usage
  local base=$1 head=$2 names
  # --no-renames: git's default detection reads a migration renamed onto a
  # new number as a rename, not an add, and the job would skip (TYRE-508, D1).
  names=$(git diff --name-only --no-renames --diff-filter=A "$base...$head" -- db/migrations) \
    || { echo "::error::git could not diff $base...$head, so the migrations the PR adds are unknown"; exit 1; }
  # Only a name golang-migrate parses counts: any other file changes nothing an
  # image meets, and the two-release line would have no number to name (D1).
  local re='^db/migrations/([0-9]+)_[^/]+\.(up|down)\.sql$' line out=""
  while IFS= read -r line; do
    line=${line%$'\r'}
    if [[ "$line" =~ $re ]]; then
      out+="${BASH_REMATCH[1]}"$'\n'
    fi
  done <<<"$names"
  printf '%s' "$out" | LC_ALL=C sort -u | paste -sd' ' -
}

[ "$#" -ge 1 ] || usage
sub=$1
shift
case "$sub" in
  added) cmd_added "$@" ;;
  *) usage ;;
esac

#!/usr/bin/env bash
# Cases for scripts/migration-head.sh (TYRE-434, ADR-0028; spec 5.6 of
# docs/superpowers/specs/2026-12-08-migrate-first-deploy-design.md). The
# head is baked into the API image and the gate holds the database to it, so
# a wrong number fails every deploy, and an empty one must stop the build.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/migration-head.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fails=0

case_run() { # name want-exit want-output dir-or-empty [file...]
  local name=$1 want_exit=$2 want_out=$3 dir=$4 got out
  shift 4
  if [ -n "$dir" ] && [ "$dir" != "$work/missing" ]; then
    rm -rf "$dir"; mkdir -p "$dir"
    for f in "$@"; do : >"$dir/$f"; done
  fi
  if [ -z "$dir" ]; then
    out=$(bash "$script" 2>/dev/null); got=$?
  else
    out=$(bash "$script" "$dir" 2>/dev/null); got=$?
  fi
  if [ "$got" -ne "$want_exit" ]; then
    echo "FAIL: $name (exit $got, wanted $want_exit)"; fails=$((fails + 1))
  elif [ "$want_exit" -eq 0 ] && [ "$out" != "$want_out" ]; then
    echo "FAIL: $name (printed '$out', wanted '$want_out')"; fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}

case_run "the highest up file" 0 73 "$work/d1" \
  000072_a.up.sql 000072_a.down.sql 000073_b.up.sql 000073_b.down.sql
case_run "numeric, not lexical" 0 10 "$work/d2" 9_a.up.sql 10_b.up.sql
case_run "a down file alone does not count" 0 5 "$work/d3" 000005_a.up.sql 000006_b.down.sql
case_run "an empty directory" 1 "" "$work/d4"
case_run "a missing directory" 1 "" "$work/missing"
case_run "no argument" 2 "" ""

last=$(cd "$here/../db/migrations" && printf '%s\n' *.up.sql | sort | tail -1)
want=$((10#${last%%_*}))
out=$(bash "$script" "$here/../db/migrations"); got=$?
if [ "$got" -eq 0 ] && [ "$out" = "$want" ]; then
  echo "ok: the repo's own migrations"
else
  echo "FAIL: the repo's own migrations (exit $got, printed '$out', wanted '$want')"; fails=$((fails + 1))
fi

[ "$fails" -eq 0 ] || { echo "$fails migration-head case(s) failed"; exit 1; }
echo "migration-head: all cases pass"

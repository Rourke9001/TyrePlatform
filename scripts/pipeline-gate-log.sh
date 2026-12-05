#!/usr/bin/env bash
# The lead carries every gate's output for the rest of the run, so a gate step
# goes to a log and only its verdict, and on red its tail, comes back
# (TYRE-498, spec section 1).
# usage: make pipeline-lint-log LOG=<log> | make pipeline-test-log LOG=<log>
set -uo pipefail

usage="usage: make pipeline-lint-log LOG=<log> | make pipeline-test-log LOG=<log>"
log=${1-}
if [ "$#" -lt 2 ] || [ -z "$log" ] || [ -d "$log" ] || [ ! -d "$(dirname -- "$log")" ] || ! : >"$log" 2>/dev/null; then
  echo "$usage" >&2
  exit 2
fi
shift

# The outer make's variables are cleared so the inner make starts as a
# top-level one does and the log path never reaches it (TYRE-498).
env -u LOG -u PLAN -u MAKEFLAGS -u MFLAGS -u MAKELEVEL "$@" >"$log" 2>&1
rc=$?

verdict="gate log $log: exit $rc"
if [ "$rc" -eq 0 ]; then
  echo "$verdict"
else
  echo "$verdict, last 40 lines:"
  tail -n 40 -- "$log"
fi
# The log ends with the verdict so a call moved to the background can be
# judged from the file (docs/lessons.md, 2026-09-24).
if [ -s "$log" ] && [ -n "$(tail -c 1 -- "$log")" ]; then printf '\n' >>"$log"; fi
echo "$verdict" >>"$log"
exit "$rc"

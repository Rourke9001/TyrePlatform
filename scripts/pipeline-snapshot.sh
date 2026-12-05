#!/usr/bin/env bash
# The five values a pipeline wake compares, in one call: the plan file's time,
# HEAD, the working tree's status and numstat, and the executing-plans ledger's
# time (TYRE-498, spec section 2). find, not rg, so CI needs no rg.
# usage: make pipeline-snapshot PLAN=<plan path>
#
# --no-optional-locks keeps git off the index lock while a teammate commits.
set -uo pipefail

usage="usage: make pipeline-snapshot PLAN=<plan path>"
if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "$usage" >&2
  exit 2
fi
plan=$1

if ! top=$(git rev-parse --show-toplevel 2>/dev/null); then
  echo "pipeline-snapshot: not inside a git work tree" >&2
  exit 1
fi
head=$(git rev-parse HEAD 2>/dev/null) || head=none

mtime() { date -u -r "$1" +%FT%T.%NZ 2>/dev/null; }

# count:hash over the exact output; the sentinel keeps trailing newlines.
digest() {
  local out
  out=$("$@" && echo x) || return 1
  out=${out%x}
  printf '%s:%s' "$(printf '%s' "$out" | wc -l | tr -d ' ')" \
    "$(printf '%s' "$out" | sha256sum | cut -c1-12)"
}

plan_time=$(mtime "$plan") || plan_time=absent
# A failed git call prints no line, since the hash of its empty output would
# read as a clean tree; git's message is on stderr (TYRE-498).
tree=$(digest git --no-optional-locks status --porcelain) || exit 1
numstat=$(digest git --no-optional-locks diff HEAD --numstat) || exit 1

base=$(basename -- "$plan")
ledger=absent
if [ -d "$top/.superpowers/sdd" ]; then
  while IFS= read -r f; do
    # A ledger can vanish between find and here (executing-plans deletes it).
    first=$(head -n 1 -- "$f" 2>/dev/null) || continue
    case $first in *"$base"*) ;; *) continue ;; esac
    t=$(mtime "$f") || continue
    if [ "$ledger" = absent ] || [[ "$t" > "$ledger" ]]; then ledger=$t; fi
  done < <(find "$top/.superpowers/sdd" -name progress.md -type f 2>/dev/null)
fi

echo "plan=$plan_time head=$head tree=$tree numstat=$numstat ledger=$ledger"

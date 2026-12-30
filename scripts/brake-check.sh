#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

limit=5

on() {
  echo "BRAKE: on, $*"
  exit 1
}

if [ "$#" -gt 1 ]; then
  echo "usage: bash scripts/brake-check.sh [<run folder>]" >&2
  exit 2
fi
run=${1:-}
here=$(git rev-parse --show-toplevel)
main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')

in_run_folders() {
  find "$here/.superpowers/sdd" "$main/.superpowers/sdd" -type f "$@" 2>/dev/null || true
}
reports=$(in_run_folders -name review-0.md)
designs=$(in_run_folders \( -name 'design-audit*.md' -o -path '*design-audit*/report.md' \) -exec grep -H '^DESIGN:' {} +)

on_branch() {
  git merge-base --is-ancestor "$1" HEAD 2>/dev/null &&
    ! git merge-base --is-ancestor "$1" origin/develop 2>/dev/null
}

read_count() {
  line=$(sed -n '/^SERIOUS:/p' "$1" 2>/dev/null || true)
  count='' keys='' commit=''
  if [[ "$line" =~ ^SERIOUS:\ ([0-9]{1,4}),\ (TYRE-[0-9]+(\ TYRE-[0-9]+)*)\ reviewed\ at\ ([0-9a-f]{7,40})[[:space:]]*$ ]]; then
    count=${BASH_REMATCH[1]} keys=${BASH_REMATCH[2]} commit=${BASH_REMATCH[4]}
  fi
}
unread() {
  on "$1 must hold one line 'SERIOUS: <n>, TYRE-123 reviewed at <sha>', and holds: ${line:-none}. Have the verifier correct it."
}

checked_since() {
  local design named key
  passed_over=''
  while IFS= read -r design; do
    if [[ "$design" =~ :DESIGN:((\ TYRE-[0-9]+)+)\ checked\ at\ ([0-9a-f]{7,40})[[:space:]]*$ ]]; then
      named="${BASH_REMATCH[1]} "
      for key in $keys; do [[ "$named" == *" $key "* ]] || named=''; done
      if [ -n "$named" ] && git merge-base --is-ancestor "$commit" "${BASH_REMATCH[3]}" 2>/dev/null && on_branch "${BASH_REMATCH[3]}"; then return 0; fi
    fi
    if grep -qwE "${keys// /|}" <<<"${design#*:DESIGN:}"; then passed_over+=" $design"; fi
  done <<<"$designs"
  return 1
}

if [ -n "$run" ]; then
  first=$run/review-0.md
  [ -s "$first" ] || on "$first is missing or empty. Have the verifier write it."
  read_count "$first"
  [ -n "$count" ] || unread "$first"
  on_branch "$commit" || on "$first reviewed $commit, which is not a commit of this branch." \
    "If the branch was rewritten, have the verifier name the commit that now holds the reviewed work."
  reports+=$'\n'$first
fi

said="no first review of this branch gives a count here"
while IFS= read -r report; do
  read_count "$report"
  if [ -z "$count" ]; then
    for sha in $(grep -oiwE '[0-9a-f]{7,40}' <<<"$line" || true); do
      if on_branch "$sha"; then unread "$report"; fi
    done
  elif ! on_branch "$commit"; then
    continue
  elif [ "$count" -lt "$limit" ]; then
    said="$report: $count serious"
  elif checked_since; then
    said="$report: $count serious, and the design was checked since"
  else
    on "$report: $count serious, and no check of the design of $keys has followed." \
      "Patch nothing yet: run /design-audit $keys and do what it says, by docs/how-work-runs.md, The review loop." \
      ${passed_over:+"These lines do not count, for their form, their tickets or their commit:$passed_over"}
  fi
done <<<"$reports"
echo "BRAKE: off, $said"

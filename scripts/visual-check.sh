#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit nullglob

usage() {
  echo "usage: bash scripts/visual-check.sh needed [<from> [<commit>]] | gate [<run folder> [<commit>]]" >&2
  exit 2
}
stop() {
  echo "visual-check.sh: $*" >&2
  exit 2
}

on_screen() {
  case $1 in
    *.md | *.test.ts | *.test.tsx | web/e2e/* | web/lint/* | web/src/test/*) return 1 ;;
    web/eslint.config.js | web/eslint-suppressions.json | web/stylelint.config.mjs | web/bundle-budget.json) return 1 ;;
    web/tsconfig.json | web/tsconfig.e2e.json | web/playwright.config.ts | web/playwright.production.config.ts) return 1 ;;
    api/internal/*_test.go) return 1 ;;
    web/* | api/internal/httpapi/* | api/internal/auth/* | db/migrations/*.up.sql | db/routines/*) return 0 ;;
    *) return 1 ;;
  esac
}

commit() {
  git rev-parse --verify --quiet --end-of-options "$1^{commit}" || stop "there is no commit $1 here"
}

merge_base() {
  git merge-base origin/develop "$1" 2>/dev/null ||
    stop "origin/develop and $1 have no merge base here, so nothing can say what changed. Run git fetch origin"
}

# With one commit, the other side is the checkout as it stands.
screen_files() {
  local names file
  names=$({
    git diff -z --name-only --no-renames "$@" -- &&
      { [ "$#" -gt 1 ] || git ls-files -z --others --exclude-standard; }
  } | tr '\0' '\n') || stop "git could not compare $*"
  while IFS= read -r file; do
    if on_screen "$file"; then printf '%s\n' "$file"; fi
  done <<<"$names"
}

needed() {
  [ "$#" -le 2 ] || usage
  local from head=${2:-} files
  [ -z "$head" ] || head=$(commit "$head")
  if [ -n "${1:-}" ]; then from=$(commit "$1"); else from=$(merge_base "${head:-HEAD}"); fi
  files=$(screen_files "$from" ${head:+"$head"})
  if [ -z "$files" ]; then
    echo "VISUAL: not needed"
  else
    printf '%s\n' "$files" "VISUAL: needed, $(wc -l <<<"$files") files"
  fi
}

shots_facts='.pictures as $all
  | "sha \(.after // "")",
    ($all[] | "file \(.file)"),
    ($all[] | select(.side == "after") | . as $one | "after \(.file)",
      (select(.new or any($all[]; .side == "before" and .name == $one.name and .width == $one.width and .theme == $one.theme) | not)
        | "alone \(.file)"))'

fault() {
  local look=${1%/shots.json} head=$2 facts sha kind file changed report last looked=''
  report=$look.md
  facts=$(jq -r "$shots_facts" "$1" 2>/dev/null | tr -d '\r') || { echo "shots.json cannot be read"; return; }
  sha=$(sed -n 's/^sha //p' <<<"$facts")
  [ -n "$sha" ] || { echo "SIDE=after was not run"; return; }
  git cat-file -e "$sha^{commit}" 2>/dev/null || { echo "it looked at $sha, which is not in this checkout"; return; }
  changed=$(screen_files "$sha" "$head")
  [ -z "$changed" ] || { echo "${changed%%$'\n'*} changed after the look at $sha"; return; }
  [ -f "$report" ] || { echo "its report ${report##*/} is missing"; return; }
  while read -r kind file; do
    case $kind in
      file) [ -s "$look/$file" ] || { echo "the picture $file is missing or empty"; return; } ;;
      alone) echo "$file has no picture of the before side"; return ;;
      after)
        looked=1
        grep -qF -- "$file" "$report" || { echo "${report##*/} does not name $file"; return; }
        ;;
    esac
  done <<<"$facts"
  [ -n "$looked" ] || { echo "it has no picture of the after side"; return; }
  last=$(tr -d '\r' <"$report" | sed '/^[[:space:]]*$/d' | tail -n 1)
  [[ "$last" =~ ^"VISUAL: findings "[0-9]+", looked at $sha"$ ]] ||
    echo "the last line of ${report##*/} is not 'VISUAL: findings <n>, looked at $sha'"
}

gate() {
  [ "$#" -le 2 ] || usage
  local run=${1:-} head base files main looks why first=''
  head=$(commit "${2:-HEAD}")
  base=$(merge_base "$head")
  files=$(screen_files "$base" "$head")
  if [ -z "$files" ]; then
    echo "VISUAL: ok, nothing that somebody sees changed"
    return
  fi
  if [ -n "$run" ]; then
    looks=("$run"/visual-*/shots.json)
  else
    main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
    looks=("$main"/.superpowers/sdd/*/visual-*/shots.json)
  fi
  if [ "${#looks[@]}" -gt 0 ]; then
    while IFS= read -r shots; do
      why=$(fault "$shots" "$head")
      if [ -z "$why" ]; then
        echo "VISUAL: ok, ${shots%/shots.json}.md"
        return
      fi
      first=${first:-"${shots%/shots.json}: $why"}
    done < <(ls -t -- "${looks[@]}")
  fi
  echo "VISUAL: refused, ${first:-"$(wc -l <<<"$files") screen files changed and nobody looked: no visual-<id>/shots.json in ${run:-any run folder}"}"
  exit 1
}

cd "$(git rev-parse --show-toplevel)"
case ${1:-} in
  needed | gate) "$@" ;;
  *) usage ;;
esac

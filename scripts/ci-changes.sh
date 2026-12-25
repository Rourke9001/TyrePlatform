#!/usr/bin/env bash
# Which of CI's jobs a pull request needs, and whether a run passed (TYRE-513,
# U351). A pull request that changes only documents skips the slow jobs, so a
# close-out does not wait for them. That is read from the files changed, never
# from a label or a title, which anyone can set.
#
# usage: ci-changes.sh SUBCOMMAND ...
#   docs-only BASE_REF BASE_SHA HEAD_SHA  prints true when the PR targets develop or main and every file it changes is a document, else false
#   result NEEDS_JSON_FILE       passes when every job passed, or was skipped where it may be
# Exit 0 passes, 1 refuses with one ::error:: line, 2 is usage.
set -euo pipefail

usage() {
  echo "usage: $0 docs-only BASE_REF BASE_SHA HEAD_SHA | result NEEDS_JSON_FILE" >&2
  exit 2
}

fail() {
  echo "::error::$*" >&2
  exit 1
}

# The jobs that run on every event, and the slow ones a documents-only pull
# request skips. A job named in neither list may be skipped by its own `if`.
ALWAYS="changes comments infra"
SLOW="database api web e2e"

# No slow job reads a file under docs/ or a Markdown file outside web/.
# Nothing in web/ counts, so a change there always runs its jobs.
is_doc() {
  case $1 in
    docs/*) return 0 ;;
    web/*) return 1 ;;
    *.md) return 0 ;;
    *) return 1 ;;
  esac
}

cmd_docs_only() {
  [ "$#" -eq 3 ] || usage
  local ref=$1 names line any=false
  shift
  # GitHub keeps the result on the head commit, whatever the base. A pass
  # against a side branch that already holds untested code would still count
  # once the PR is retargeted to develop, so only develop and main may skip.
  case $ref in
    develop | main) ;;
    *)
      echo false
      return
      ;;
  esac
  # A diff that cannot be read runs every job: a wrong "false" costs minutes,
  # a wrong "true" merges untested code.
  if ! names=$(git diff --name-only --no-renames "$1...$2" 2>/dev/null); then
    echo "::warning::git could not diff $1...$2, so every job runs" >&2
    echo false
    return
  fi
  while IFS= read -r line; do
    line=${line%$'\r'}
    [ -n "$line" ] || continue
    any=true
    if ! is_doc "$line"; then
      echo false
      return
    fi
  done <<<"$names"
  echo "$any"
}

cmd_result() {
  [ "$#" -eq 1 ] || usage
  local file=$1 docs bad
  jq -e 'type == "object"' "$file" >/dev/null 2>&1 \
    || fail "$file is not the run's needs as a JSON object, so the result is unknown"
  docs=$(jq -r '.changes.outputs.docs_only // "false"' "$file" | tr -d '\r')
  local must=$ALWAYS
  [ "$docs" = true ] || must="$must $SLOW"
  bad=$(jq -r --arg must "$must" '
    . as $n
    | [ ($must | split(" ")[] | select(($n[.].result // "missing") != "success")
          | "\(.) \($n[.].result // "missing")"),
        (to_entries[] | select(.value.result != "success" and .value.result != "skipped")
          | "\(.key) \(.value.result)") ]
    | unique | join(", ")' "$file" | tr -d '\r')
  [ -z "$bad" ] || fail "CI did not pass: $bad"
  if [ "$docs" = true ]; then
    echo "CI passed. Only documents changed, so the slow jobs were skipped: $SLOW"
  else
    echo "CI passed"
  fi
}

[ "$#" -ge 1 ] || usage
sub=$1
shift
case $sub in
  docs-only) cmd_docs_only "$@" ;;
  result) cmd_result "$@" ;;
  *) usage ;;
esac

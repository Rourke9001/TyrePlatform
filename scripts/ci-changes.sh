#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: $0 docs-only BASE_REF BASE_SHA HEAD_SHA | result NEEDS_JSON_FILE" >&2
  exit 2
}

fail() {
  echo "::error::$*" >&2
  exit 1
}

ALWAYS="changes comments infra migration-changes"
SLOW="database api web e2e"

is_doc() {
  case $1 in
    docs/runbooks/provision-a-tenant.md) return 1 ;;
    docs/*) return 0 ;;
    web/* | db/routines/*) return 1 ;;
    *.md) return 0 ;;
    *) return 1 ;;
  esac
}

cmd_docs_only() {
  [ "$#" -eq 3 ] || usage
  local ref=$1 names line any=false
  shift
  case $ref in
    develop | main) ;;
    *)
      echo false
      return
      ;;
  esac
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

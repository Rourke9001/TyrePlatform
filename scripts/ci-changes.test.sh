#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/ci-changes.sh"
ci="$here/../.github/workflows/ci.yml"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/home"

export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=ci GIT_AUTHOR_EMAIL=ci@example.test
export GIT_COMMITTER_NAME=ci GIT_COMMITTER_EMAIL=ci@example.test

fails=0

run_case() {
  local name=$1 want=$2 want_out=$3 frag=$4 out err got why=""
  shift 4
  out=$("$@" 2>"$work/stderr")
  got=$?
  err=$(cat "$work/stderr")
  if [ "$got" -ne "$want" ]; then
    why="exit $got, wanted $want"
  elif [ "$want_out" != "*" ] && [ "$out" != "$want_out" ]; then
    why="stdout '$out', wanted '$want_out'"
  elif [ -n "$frag" ] && [[ "$out
$err" != *"$frag"* ]]; then
    why="no '$frag' in the output"
  fi
  if [ -n "$why" ]; then
    echo "FAIL: $name: $why"
    [ -z "$out" ] || echo "  stdout: $out"
    [ -z "$err" ] || echo "  stderr: $err"
    fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}

repo="$work/repo"
git init -q -b main "$repo"
cd "$repo" || exit 1
mkdir -p docs/adr docs/runbooks docs/superpowers/specs web/src api db/routines .claude
for f in README.md CLAUDE.md docs/adr/0001.md docs/runbooks/provision-a-tenant.md docs/superpowers/specs/panels.ts \
  web/CLAUDE.md web/src/a.ts api/main.go api/CLAUDE.md db/CLAUDE.md .claude/x.md; do
  echo one >"$f"
done
git add -A && git commit -q -m base
base=$(git rev-parse HEAD)

change() {
  git checkout -q --detach "$base"
  local f
  for f in "$@"; do echo two >>"$f"; done
  git add -A && git commit -q -m change
  git rev-parse HEAD
}

head=$(change docs/adr/0001.md README.md)
run_case "docs and a root Markdown file are documents" 0 true "" bash "$script" docs-only develop "$base" "$head"
run_case "a pull request into main may skip too" 0 true "" bash "$script" docs-only main "$base" "$head"
run_case "a pull request into any other branch runs everything" 0 false "" bash "$script" docs-only TYRE-1-side "$base" "$head"
head=$(change docs/superpowers/specs/panels.ts)
run_case "any file under docs/ is a document" 0 true "" bash "$script" docs-only develop "$base" "$head"
head=$(change api/CLAUDE.md db/CLAUDE.md .claude/x.md CLAUDE.md)
run_case "instructions outside web/ are documents" 0 true "" bash "$script" docs-only develop "$base" "$head"
head=$(change docs/runbooks/provision-a-tenant.md)
run_case "the runbook whose SQL a test runs is not a document" 0 false "" bash "$script" docs-only develop "$base" "$head"
head=$(change web/CLAUDE.md)
run_case "nothing in web/ is a document, Markdown included" 0 false "" bash "$script" docs-only develop "$base" "$head"
head=$(change db/routines/README.md)
run_case "nothing in db/routines/ is a document, as the check there refuses it" 0 false "" bash "$script" docs-only develop "$base" "$head"
head=$(change docs/adr/0001.md api/main.go)
run_case "one code file among documents runs everything" 0 false "" bash "$script" docs-only develop "$base" "$head"
head=$(change web/src/a.ts)
run_case "a code file alone runs everything" 0 false "" bash "$script" docs-only develop "$base" "$head"
git checkout -q --detach "$base"
git mv api/main.go docs/main.md && git commit -q -m move
head=$(git rev-parse HEAD)
run_case "a code file moved into docs/ is still a code change" 0 false "" bash "$script" docs-only develop "$base" "$head"
git checkout -q --detach "$base"
git commit -q --allow-empty -m nothing
head=$(git rev-parse HEAD)
run_case "a pull request with no files runs everything" 0 false "" bash "$script" docs-only develop "$base" "$head"
run_case "a diff git cannot read runs everything" 0 false "every job runs" \
  bash "$script" docs-only develop 0000000000000000000000000000000000000000 "$head"
run_case "docs-only takes a base branch and two shas" 2 "" usage bash "$script" docs-only "$base" "$head"
cd "$work" || exit 1

needs() {
  local docs=$1 pair job res out
  shift
  out="{\"changes\":{\"result\":\"success\",\"outputs\":{\"docs_only\":\"$docs\"}}"
  for pair in "$@"; do
    job=${pair%%=*} res=${pair#*=}
    out+=",\"$job\":{\"result\":\"$res\",\"outputs\":{}}"
  done
  printf '%s}' "$out" >"$work/needs.json"
  echo "$work/needs.json"
}

all_pass="comments=success infra=success migration-changes=success database=success api=success web=success e2e=success"
run_case "every job passed" 0 "CI passed" "" \
  bash "$script" result "$(needs false $all_pass migration-compat=skipped)"
run_case "the check of the migration files skipped fails, documents or not" 1 "" "migration-changes skipped" \
  bash "$script" result "$(needs true comments=success infra=success migration-changes=skipped)"
run_case "documents only: the slow jobs skipped" 0 "*" "slow jobs were skipped" \
  bash "$script" result "$(needs true comments=success infra=success migration-changes=success database=skipped api=skipped web=skipped e2e=skipped)"
run_case "a slow job skipped when code changed fails" 1 "" "database skipped" \
  bash "$script" result "$(needs false comments=success infra=success migration-changes=success database=skipped api=success web=success e2e=success)"
run_case "the comment check skipped fails, documents or not" 1 "" "comments skipped" \
  bash "$script" result "$(needs true comments=skipped infra=success migration-changes=success database=skipped api=skipped web=skipped e2e=skipped)"
run_case "a failed job fails" 1 "" "web failure" \
  bash "$script" result "$(needs false comments=success infra=success migration-changes=success database=success api=success web=failure e2e=success)"
run_case "a cancelled job fails, even one that may skip" 1 "" "migration-compat cancelled" \
  bash "$script" result "$(needs false $all_pass migration-compat=cancelled)"
run_case "a job missing from needs fails" 1 "" "e2e missing" \
  bash "$script" result "$(needs false comments=success infra=success migration-changes=success database=success api=success web=success)"
printf '%s' '{"changes":{"result":"failure","outputs":{}},"comments":{"result":"success"},"infra":{"result":"success"},"database":{"result":"skipped"},"api":{"result":"skipped"},"web":{"result":"skipped"},"e2e":{"result":"skipped"}}' >"$work/needs.json"
run_case "a failed changes job fails, and its skipped jobs with it" 1 "" "changes failure" \
  bash "$script" result "$work/needs.json"
printf 'not json' >"$work/needs.json"
run_case "needs that are not JSON fail" 1 "" "result is unknown" bash "$script" result "$work/needs.json"

jobs=$(tr -d '\r' <"$ci" | awk '/^jobs:/{on=1; next} on && /^[^ #]/{on=0} on && /^  [a-z0-9_-]+:$/{sub(/:$/, ""); print $1}' \
  | grep -vxE 'deploy-staging|deploy-prod|result' | LC_ALL=C sort)
listed=$(tr -d '\r' <"$ci" | awk '/^  result:$/{on=1; next} on && /^  [a-z0-9_-]+:$/{on=0} on && /^    needs: \[/{print}' \
  | sed -E 's/^    needs: \[//; s/\].*$//' | tr ',' '\n' | tr -d ' ' | LC_ALL=C sort)
run_case "the result job waits on every job" 0 "$jobs" "" printf '%s' "$listed"
[ "$(printf '%s\n' "$jobs" | wc -l)" -ge 9 ] || { echo "FAIL: read fewer than 9 jobs from ci.yml"; fails=$((fails + 1)); }

slow=$(sed -n 's/^SLOW="\(.*\)"$/\1/p' "$script")
[ -n "$slow" ] || { echo "FAIL: no SLOW list in ci-changes.sh"; fails=$((fails + 1)); }
for job in $slow; do
  body=$(tr -d '\r' <"$ci" | awk -v j="  $job:" '$0 == j {on=1; next} on && /^  [a-z0-9_-]+:$/{on=0} on')
  if grep -q "^    needs: changes$" <<<"$body" && grep -q "^    if: .*needs.changes.outputs.docs_only != 'true'" <<<"$body"; then
    echo "ok: $job skips only on a documents-only pull request"
  else
    echo "FAIL: $job does not need changes with the documents-only condition"
    fails=$((fails + 1))
  fi
done

calls() {
  if tr -d '\r' <"$ci" | awk -v j="  $1:" '$0 == j {on=1; next} on && /^  [a-z0-9_-]+:$/{on=0} on' | grep -qxE -- " +(run: )?$2"; then
    echo "ok: ci.yml's $1 job runs $2"
  else
    echo "FAIL: ci.yml's $1 job does not run $2"
    fails=$((fails + 1))
  fi
}
calls database 'node scripts/routines.test.mjs'
calls database 'node scripts/routines.mjs check'
calls comments 'node scripts/check-ruling-numbers.mjs --self-test'
calls comments 'node scripts/check-ruling-numbers.mjs'

if [ "$fails" -gt 0 ]; then
  echo "$fails case(s) failed"
  exit 1
fi
echo "all ci-changes cases passed"

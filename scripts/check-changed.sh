#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

db='' api='' web='' tools=''
everything() { db=1 api=1 web=1 tools=1; }

if ! base=$(git merge-base origin/develop HEAD 2>/dev/null); then
  echo "No merge base with origin/develop, so everything runs."
  everything
  files=''
else
  files=$({
    git diff --name-only --no-renames "$base"
    git ls-files --others --exclude-standard
  } | LC_ALL=C sort -u)
fi

while IFS= read -r file; do
  file=${file%$'\r'}
  case $file in
    '') ;;
    scripts/provision-tenant.test.sh) db=1 tools=1 ;;
    scripts/write-web-config.mjs | scripts/read-env.mjs) web=1 tools=1 ;;
    .claude/* | .githooks/* | .github/* | infra/* | scripts/* | Makefile) tools=1 ;;
    docs/* | *.md) ;;
    db/*) db=1 api=1 tools=1 ;;
    api/go.mod) api=1 tools=1 ;;
    api/*) api=1 ;;
    web/*) web=1 ;;
    *)
      echo "No rule for $file, so everything runs."
      everything
      ;;
  esac
done <<<"$files"

run() {
  echo "== make $*"
  make "$@"
}
run hooks-install lint
if [ -n "$db$api" ]; then
  if [ -n "${CHECK_CLOUD:-}" ]; then run cloud-env-check; fi
  run db-reset
fi
if [ -n "$db" ]; then run db-test db-test-privileged db-provision-test; fi
if [ -n "$api" ]; then run api-test; fi
if [ -n "$web" ]; then run web-test web-production; fi
if [ -n "$tools" ]; then run tools-test; fi
echo "check-changed passed: database=${db:-0} api=${api:-0} web=${web:-0} tools=${tools:-0}"

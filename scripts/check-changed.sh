#!/usr/bin/env bash
# Lint, then every test of each folder this branch touches, committed or not
# (TYRE-513). The whole `make check` runs past the time one agent command may
# take; CI on the pushed head is the full gate.
#
# usage: check-changed.sh
# Exits with the first failing target's status.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

db='' api='' web='' tools=''
everything() { db=1 api=1 web=1 tools=1; }

if ! base=$(git merge-base origin/develop HEAD 2>/dev/null); then
  echo "No merge base with origin/develop, so everything runs."
  everything
  files=''
else
  # --no-renames: a file moved out of a folder still counts against the
  # folder it left, so that folder's tests run.
  files=$({
    git diff --name-only --no-renames "$base"
    git ls-files --others --exclude-standard
  } | LC_ALL=C sort -u)
fi

while IFS= read -r file; do
  file=${file%$'\r'}
  case $file in
    '') ;;
    # The tests of our own scripts and hooks read these, agent files included.
    .claude/* | .githooks/* | .github/* | infra/* | scripts/* | Makefile) tools=1 ;;
    docs/* | *.md) ;;
    # The Go integration tests run against the migrated, seeded database.
    db/*) db=1 api=1 ;;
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
if [ -n "$db$api" ]; then run db-reset; fi
if [ -n "$db" ]; then run db-test db-test-privileged db-provision-test; fi
if [ -n "$api" ]; then run api-test; fi
if [ -n "$web" ]; then run web-test web-production; fi
if [ -n "$tools" ]; then run tools-test; fi
echo "check-changed passed: database=${db:-0} api=${api:-0} web=${web:-0} tools=${tools:-0}"

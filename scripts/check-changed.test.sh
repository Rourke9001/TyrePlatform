#!/usr/bin/env bash
# Cases for scripts/check-changed.sh (TYRE-513). git runs for real on a
# repository built here; make is a stub that records its arguments, asserted
# to be the one on PATH before any case runs.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/check-changed.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/home"

# No host config, hook or signing setting can change a result.
export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=cc GIT_AUTHOR_EMAIL=cc@example.test
export GIT_COMMITTER_NAME=cc GIT_COMMITTER_EMAIL=cc@example.test

cat >"$work/bin/make" <<EOF
#!/usr/bin/env bash
echo "\$*" >>"$work/calls"
[ "\${STUB_FAIL:-}" != "\$1" ]
EOF
chmod +x "$work/bin/make"
export PATH="$work/bin:$PATH"

fails=0
fail() {
  echo "FAIL: $*"
  fails=$((fails + 1))
}

if [ "$(command -v make)" != "$work/bin/make" ]; then
  echo "FAIL: the stub make is not the one on PATH: $(command -v make)"
  exit 1
fi

# A repository whose origin/develop is its first commit, holding one file in
# each folder the script maps.
repo="$work/repo"
git init -q -b develop "$repo"
cd "$repo" || exit 1
mkdir -p docs db api web .claude scripts infra .github
for f in docs/a.md README.md db/a.sql api/a.go api/go.mod web/a.ts web/CLAUDE.md .claude/a.md scripts/a.sh scripts/provision-tenant.test.sh scripts/write-web-config.mjs scripts/read-env.mjs infra/a.bicep .github/a.yml Makefile docker-compose.yml; do
  echo one >"$f"
done
git add -A && git commit -q -m base
git update-ref refs/remotes/origin/develop HEAD
base=$(git rev-parse HEAD)

# check NAME WANT_EXIT WANT_CALLS: runs the script from a clean copy of base
# after the caller's changes, and compares make's calls, one per line.
check() {
  local name=$1 want=$2 want_calls=$3 got calls
  rm -f "$work/calls"
  bash "$script" >"$work/out" 2>&1
  got=$?
  calls=$(cat "$work/calls" 2>/dev/null)
  if [ "$got" -ne "$want" ]; then
    fail "$name: exit $got, wanted $want"
    sed 's/^/  /' "$work/out"
  elif [ "$calls" != "$want_calls" ]; then
    fail "$name: make was called with:"
    sed 's/^/  /' <<<"$calls"
    echo "  wanted:"
    sed 's/^/  /' <<<"$want_calls"
  else
    echo "ok: $name"
  fi
  git reset -q --hard "$base"
  git clean -qfd
}

lint='hooks-install lint'
db="db-test db-test-privileged db-provision-test"

echo two >>docs/a.md
echo two >>README.md
echo two >>web/CLAUDE.md
check "documents only: lint and nothing else" 0 "$lint"

echo two >>web/a.ts
check "web/ runs the web tests" 0 "$lint
web-test web-production"

echo two >>api/a.go
check "api/ resets the database for the Go tests" 0 "$lint
db-reset
api-test"

echo two >>db/a.sql
check "db/ runs the database suites, the Go tests and the tools tests" 0 "$lint
db-reset
$db
api-test
tools-test"

echo two >>api/go.mod
check "api/go.mod also runs the tools tests" 0 "$lint
db-reset
api-test
tools-test"

echo two >>scripts/provision-tenant.test.sh
check "the provisioning suite runs the database suites" 0 "$lint
db-reset
$db
tools-test"

for f in scripts/write-web-config.mjs scripts/read-env.mjs; do
  echo two >>"$f"
  check "$f runs the web tests" 0 "$lint
web-test web-production
tools-test"
done

echo two >>api/a.go
CHECK_CLOUD=CLOUD=1 check "in a cloud session the database targets check the environment first" 0 "$lint
cloud-env-check
db-reset
api-test"

echo two >>web/a.ts
CHECK_CLOUD=CLOUD=1 check "in a cloud session a web change needs no database check" 0 "$lint
web-test web-production"

for f in .claude/a.md scripts/a.sh infra/a.bicep .github/a.yml Makefile; do
  echo two >>"$f"
  check "$f runs the tools tests" 0 "$lint
tools-test"
done

echo two >>docker-compose.yml
check "a file with no rule runs everything" 0 "$lint
db-reset
$db
api-test
web-test web-production
tools-test"

echo new >web/b.ts
check "an untracked file counts" 0 "$lint
web-test web-production"

echo two >>api/a.go
git add -A && git commit -q -m committed
check "a committed change counts" 0 "$lint
db-reset
api-test"

git mv api/a.go docs/a.go.md && git commit -q -m move
check "a file moved out of api/ still runs api's tests" 0 "$lint
db-reset
api-test"

echo two >>web/a.ts
STUB_FAIL=hooks-install check "a failing lint stops before any test" 1 "$lint"

echo two >>web/a.ts
echo two >>api/a.go
STUB_FAIL=db-reset check "a failing target stops the run" 1 "$lint
db-reset"

git update-ref -d refs/remotes/origin/develop
check "no origin/develop runs everything" 0 "$lint
db-reset
$db
api-test
web-test web-production
tools-test"
echo "a b" >"web/c d.ts"
git update-ref refs/remotes/origin/develop "$base"
check "a name with a space counts" 0 "$lint
web-test web-production"

cd "$work" || exit 1
if [ "$fails" -gt 0 ]; then
  echo "$fails case(s) failed"
  exit 1
fi
echo "all check-changed cases passed"

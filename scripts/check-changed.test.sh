#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/check-changed.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/home"

export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=cc GIT_AUTHOR_EMAIL=cc@example.test
export GIT_COMMITTER_NAME=cc GIT_COMMITTER_EMAIL=cc@example.test

cat >"$work/bin/make" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$STUB_DIR/calls"
echo "$1 begins" | tee -a "$STUB_DIR/spans"
: >"$STUB_DIR/begun.$1"
for other in ${STUB_MEET:-}; do
  [[ " $STUB_MEET " == *" $1 "* ]] || break
  for ((i = 0; i < 300; i++)); do
    [ ! -e "$STUB_DIR/begun.$other" ] || break
    sleep 0.1
  done
  [ -e "$STUB_DIR/begun.$other" ] || { echo "$1 never met $other"; exit 1; }
done
if [ -n "${STUB_HANG:-}" ]; then
  echo "$CHECK_RUN" >"$STUB_DIR/check-run"
  echo $$ >>"$STUB_DIR/pids"
  exec sleep 300
fi
echo "$1 ends" | tee -a "$STUB_DIR/spans"
if [ "${STUB_FAIL:-}" = "$1" ]; then
  if [ "$1" = tools-test ]; then
    printf 'make[1]: *** [Makefile:1: %s\n' 'hooks-test] Error 1' 'ci-changes-test] Killed'
    echo "make[1]: *** No rule to make target 'gone-test', needed by 'all'."
  fi
  echo "make: *** [Makefile:2: $1] Error 2"
  exit 2
fi
EOF
cat >"$work/bin/nproc" <<'EOF'
#!/usr/bin/env bash
echo "${STUB_CPUS:-4}"
EOF
cat >"$work/bin/docker" <<'EOF'
#!/usr/bin/env bash
case "$*" in
  "ps -q --filter label=check-run=$(cat "$STUB_DIR/check-run")") printf 'c1\nc2\n' ;;
  *) echo "$*" >>"$STUB_DIR/docker-calls" ;;
esac
EOF
chmod +x "$work/bin/make" "$work/bin/nproc" "$work/bin/docker"
export STUB_DIR="$work" PATH="$work/bin:$PATH"

fails=0
fail() {
  echo "FAIL: $*"
  fails=$((fails + 1))
}

for tool in make nproc docker; do
  if [ "$(command -v "$tool")" != "$work/bin/$tool" ]; then
    echo "FAIL: the stub $tool is not the one on PATH: $(command -v "$tool")"
    exit 1
  fi
done

repo="$work/repo"
git init -q -b develop "$repo"
cd "$repo" || exit 1
mkdir -p docs/runbooks db/routines api web .claude scripts infra .github
for f in docs/a.md docs/runbooks/provision-a-tenant.md README.md db/a.sql db/routines/README.md api/a.go api/go.mod web/a.ts web/CLAUDE.md .claude/a.md scripts/a.sh scripts/provision-tenant.test.sh scripts/load-tenant-file.sh scripts/routines.mjs scripts/database.sh scripts/role-lock.sh scripts/write-web-config.mjs scripts/read-env.mjs infra/a.bicep .github/a.yml Makefile docker-compose.yml; do
  echo one >"$f"
done
git add -A && git commit -q -m base
git update-ref refs/remotes/origin/develop HEAD
base=$(git rev-parse HEAD)

check() {
  local name=$1 want=$2 want_calls=$3 got calls
  shift 3
  rm -f "$work/calls" "$work/spans" "$work"/begun.*
  bash "$script" "$@" >"$work/out" 2>&1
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

lint=lint
db="db-test
db-test-privileged
db-routines-check
db-provision-test"
everything="lint
web-production
db-reset
$db
api-test
web-test
tools-test"

echo two >>docs/a.md
echo two >>README.md
echo two >>web/CLAUDE.md
check "documents only: lint and nothing else" 0 "$lint"

echo two >>docs/runbooks/provision-a-tenant.md
check "the runbook whose SQL a test runs is tested with the database" 0 "$lint
db-reset
$db
tools-test"

echo two >>web/a.ts
check "web/ runs the web tests" 0 "$lint
web-production
web-test"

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

echo two >>db/routines/README.md
check "a document in db/routines/ runs the database suites, as the check there refuses it" 0 "$lint
db-reset
$db
api-test
tools-test"

echo two >>api/go.mod
check "api/go.mod also runs the tools tests" 0 "$lint
db-reset
api-test
tools-test"

for f in scripts/provision-tenant.test.sh scripts/load-tenant-file.sh scripts/routines.mjs; do
  echo two >>"$f"
  check "$f runs the database suites" 0 "$lint
db-reset
$db
tools-test"
done

for f in scripts/database.sh scripts/role-lock.sh; do
  echo two >>"$f"
  check "$f runs the database suites and the Go tests" 0 "$lint
db-reset
$db
api-test
tools-test"
done

for f in scripts/write-web-config.mjs scripts/read-env.mjs; do
  echo two >>"$f"
  check "$f runs the web tests" 0 "$lint
web-production
web-test
tools-test"
done

echo two >>api/a.go
CHECK_CLOUD=CLOUD=1 check "in a cloud session the database targets check the environment first" 0 "$lint
cloud-env-check
db-reset
api-test"

echo two >>web/a.ts
CHECK_CLOUD=CLOUD=1 check "in a cloud session a web change needs no database check" 0 "$lint
web-production
web-test"

for f in .claude/a.md scripts/a.sh infra/a.bicep .github/a.yml Makefile; do
  echo two >>"$f"
  check "$f runs the tools tests" 0 "$lint
tools-test"
done

echo two >>docker-compose.yml
check "a file with no rule runs everything" 0 "$everything"
check "make check runs everything, whatever changed" 0 "$everything" all

echo new >web/b.ts
check "an untracked file counts" 0 "$lint
web-production
web-test"

echo two >>api/a.go
git add -A && git commit -q -m committed
check "a committed change counts" 0 "$lint
db-reset
api-test"

git mv api/a.go docs/a.go.md && git commit -q -m move
check "a file moved out of api/ still runs api's tests" 0 "$lint
db-reset
api-test"

reports() {
  local name=$1 want=$2 got
  got=$(grep -E '^(FAILED|DID NOT RUN|All passed)' "$work/out")
  if [ "$got" != "$want" ] || [ "$(tail -n 1 "$work/out")" != "${want##*$'\n'}" ]; then
    fail "$name: the run ended with:"
    tail -n 12 "$work/out" | sed 's/^/  /'
  else
    echo "ok: $name"
  fi
}
STUB_FAIL=lint check "a failing lint stops no other group" 1 "lint
db-reset
$db
api-test
web-test
tools-test" all
reports "a failing lint is named, and web-production did not run" "FAILED: lint
DID NOT RUN: web-production"
STUB_FAIL=db-reset check "a failing db-reset stops the database tests alone" 1 "lint
web-production
db-reset
web-test
tools-test" all
reports "a failing db-reset is named, and each database test did not run" "FAILED: db-reset
DID NOT RUN: db-test
DID NOT RUN: db-test-privileged
DID NOT RUN: db-routines-check
DID NOT RUN: db-provision-test
DID NOT RUN: api-test"
for t in web-production db-test-privileged api-test web-test tools-test; do
  STUB_FAIL=$t bash "$script" all >"$work/out" 2>&1
  [ "$?" -eq 1 ] || fail "a failing $t left the run's exit code at 0"
  case $t in
    db-test-privileged) reports "a failing $t is named" "FAILED: $t
DID NOT RUN: db-routines-check
DID NOT RUN: db-provision-test
DID NOT RUN: api-test" ;;
    tools-test) reports "a failing $t is named, with the suites that failed in it" "FAILED: $t, in hooks-test ci-changes-test gone-test" ;;
    *) reports "a failing $t is named" "FAILED: $t" ;;
  esac
done

line_of() { grep -nxF -- "$1" "$work/spans" | cut -d: -f1; }
follows() {
  local name=$1 before after
  shift
  while [ "$#" -gt 1 ]; do
    before=$(line_of "$1 ends") after=$(line_of "$2 begins")
    if [ -z "$before" ] || [ -z "$after" ] || [ "$before" -ge "$after" ]; then
      fail "$name: $2 began before $1 ended"
      return
    fi
    shift
  done
  echo "ok: $name"
}
rm -f "$work/spans" "$work"/begun.*
STUB_CPUS=8 STUB_MEET="lint db-reset web-test tools-test" bash "$script" all >"$work/out" 2>&1 \
  || fail "8 processors: $(cat "$work/out")"
if grep -q 'never met' "$work/out"; then fail "8 processors run the four groups at the same time"; else
  echo "ok: 8 processors run the four groups at the same time"; fi
follows "the database targets keep their order beside other groups" db-reset db-test db-test-privileged db-routines-check db-provision-test api-test
follows "web/dist has one writer at a time" lint web-production
whole=ok
for t in $everything; do
  [ "$(grep -A 2 -xF "== make $t" "$work/out")" = "== make $t
$t begins
$t ends" ] || whole="$t"
done
if [ "$whole" = ok ]; then echo "ok: the output of each group is printed whole"; else
  fail "the output of $whole is mixed with another group's"; fi

# shellcheck disable=SC2086
one_by_one=$(printf '%s begins\n%s ends\n' $(printf '%s\n' $everything | sed 'p'))
for case in "STUB_CPUS=4 CHECK_CLOUD=" "STUB_CPUS=16 CHECK_CLOUD=CLOUD=1"; do
  rm -f "$work/spans"
  # shellcheck disable=SC2086
  env $case bash "$script" all >"$work/out" 2>&1
  if [ "$(grep -v '^cloud-env-check ' "$work/spans")" = "$one_by_one" ]; then echo "ok: $case runs one target at a time"; else
    fail "$case ran: $(cat "$work/spans")"; fi
done

rm -f "$work/pids" "$work"/begun.*
set -m
STUB_CPUS=8 STUB_HANG=1 bash "$script" all >"$work/out" 2>&1 &
run=$!
set +m
for ((i = 0; i < 300; i++)); do
  [ "$(wc -l 2>/dev/null <"$work/pids" || echo 0)" -lt 4 ] || break
  sleep 0.1
done
kill -TERM "$run"
wait "$run"
got=$?
left=0
while read -r pid; do ! kill -0 "$pid" 2>/dev/null || left=$((left + 1)); done <"$work/pids"
if [ "$got" -eq 130 ] && [ "$left" -eq 0 ] && [ "$(wc -l <"$work/pids")" -eq 4 ]; then
  echo "ok: a stopped run leaves nothing running"
else
  fail "a stopped run exited $got and left $left of $(wc -l <"$work/pids") targets running"
fi
if [ "$(cat "$work/docker-calls" 2>/dev/null)" = $'kill c1\nkill c2' ]; then
  echo "ok: a stopped run ends the containers it started, and no other"
else
  fail "a stopped run made these docker calls: $(cat "$work/docker-calls" 2>/dev/null)"
fi

git update-ref -d refs/remotes/origin/develop
check "no origin/develop runs everything" 0 "$everything"
echo "a b" >"web/c d.ts"
git update-ref refs/remotes/origin/develop "$base"
check "a name with a space counts" 0 "$lint
web-production
web-test"

cd "$work" || exit 1
if [ "$fails" -gt 0 ]; then
  echo "$fails case(s) failed"
  exit 1
fi
echo "all check-changed cases passed"

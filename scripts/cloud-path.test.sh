#!/usr/bin/env bash
# Cases for make check's cloud path (TYRE-497, section 8 of
# docs/superpowers/specs/2026-12-05-cloud-check-path-design.md): the switch,
# the checks before a cloud gate, the Postgres start and the four skips. They
# read the real Makefile with make -n and run its cloud scripts on stubs, so
# none needs Postgres, Go or Docker.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)
# POSIX form: a C:/ folder on PATH is never searched in Git Bash
# (docs/lessons.md, 2026-11-11).
work=$(cd "$(mktemp -d)" && pwd)
trap 'rm -rf "$work"' EXIT
fails=0
real_make=$(command -v make)
want_go=$(sed -nE 's/^go[[:space:]]+([0-9]+\.[0-9]+).*/\1/p' "$root/api/go.mod")

pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; fails=$((fails + 1)); }
# ok <label>: passes when the command just before it succeeded.
ok() {
  local st=$?
  if [ "$st" -eq 0 ]; then pass "$1"; else fail "$1"; fi
}

# Every make here starts as a top-level make in a local session does, so a
# caller's own cloud-mode make test cannot change what a case expects.
cleared=(-u MAKEFLAGS -u MFLAGS -u MAKELEVEL -u CLOUD -u CLAUDE_CODE_REMOTE
  -u PSQL_SUPER -u PSQL_APP -u MIGRATE -u PG_PORT -u PG_CONTAINER -u PG_DB
  -u TEST_DATABASE_URL -u TEST_ADMIN_DATABASE_URL -u TEST_JOB_DATABASE_URL)
names=(PSQL_SUPER PSQL_APP MIGRATE TEST_DATABASE_URL TEST_ADMIN_DATABASE_URL TEST_JOB_DATABASE_URL)

# dry [NAME=value ...] -- <make args>: make -n's output, CRs and trailing
# blanks stripped (docs/lessons.md, 2026-11-10); the status is make's.
dry() {
  local assigns=() rc
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do assigns+=("$1"); shift; done
  shift
  env "${cleared[@]}" "${assigns[@]}" timeout 60 "$real_make" -n -s -C "$root" "$@" >"$work/dry.out" 2>&1
  rc=$?
  tr -d '\r' <"$work/dry.out" | sed -E 's/[[:space:]]+$//'
  return "$rc"
}

# run_make [NAME=value ...] -- <make args>: a real run with $stub_path first on
# PATH when it is set; sets out and rc.
run_make() {
  local assigns=()
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do assigns+=("$1"); shift; done
  shift
  env "${cleared[@]}" PATH="${stub_path:+$stub_path:}$PATH" "${assigns[@]}" \
    timeout 60 "$real_make" -s -C "$root" "$@" >"$work/run.out" 2>&1
  rc=$?
  out=$(tr -d '\r' <"$work/run.out" | sed -E 's/[[:space:]]+$//')
}

has() { if [[ "$2" == *"$3"* ]]; then pass "$1"; else fail "$1: no line holds '$3'"; fi; }
lacks() { if [[ "$2" == *"$3"* ]]; then fail "$1: a line holds '$3'"; else pass "$1"; fi; }
has_line_with() {
  local l
  while IFS= read -r l; do
    if [[ "$l" == *"$3"* && "$l" == *"$4"* ]]; then pass "$1"; return; fi
  done <<<"$2"
  fail "$1: no line holds both '$3' and '$4'"
}
line_of() {
  local n=0 l
  while IFS= read -r l; do
    n=$((n + 1))
    if [[ "$l" == *"$2"* ]]; then echo "$n"; return; fi
  done <<<"$1"
  echo 0
}
count_of() {
  local c=0 l
  while IFS= read -r l; do [[ "$l" == *"$2"* ]] && c=$((c + 1)); done <<<"$1"
  echo "$c"
}
# A missing needle's line_of is 0, so order is never read from a bare compare.
in_order() {
  local label=$1 text=$2 prev=0 n needle
  shift 2
  for needle in "$@"; do
    n=$(line_of "$text" "$needle")
    if [ "$n" -le "$prev" ]; then fail "$label: '$needle' at line $n, not below line $prev"; return; fi
    prev=$n
  done
  pass "$label"
}
nth() { sed -n "${2}p" <<<"$1"; }

# resolves <PATH> <tool> <want>: command -v under that PATH prints want, or
# nothing when want is empty (docs/lessons.md, 2026-11-11).
resolves() { [ "$(PATH=$1; command -v "$2")" = "$3" ]; }

# A stub must resolve inside a recipe of the real make, as it would for the
# recipe under test, or the cases that rest on it fail unrun.
mkdir -p "$work/probe"
printf 'SHELL := /bin/bash\nprobe:\n\t@bash -c %s\n' "'command -v \$(TOOL)'" >"$work/probe/Makefile"
probe() {
  local got
  got=$(env "${cleared[@]}" PATH="$1:$PATH" timeout 10 "$real_make" -s -C "$work/probe" probe TOOL="$2" 2>&1 | tr -d '\r')
  [[ "$got" == */"${1##*/}/$2" ]]
}

# Stubs start #!$BASH, expanded here, so they run on a PATH of stubs alone,
# and are made executable at once: Git Bash runs a #! file whatever its mode,
# and Linux does not (TYRE-497).
mkdir -p "$work/stub-go" "$work/empty" "$work/goroot/bin" "$work/goroot-bare" "$work/stub-make"
cat >"$work/stub-go/go" <<EOF
#!$BASH
printf 'GOTOOLCHAIN=%s PWD=%s %s\n' "\${GOTOOLCHAIN-unset}" "\$PWD" "\$*" >>"$work/go.rec"
case "\$*" in
  'env GOVERSION')
    [ -z "\${STUB_GOVERSION_RC-}" ] || exit "\$STUB_GOVERSION_RC"
    printf '%s\n' "\${STUB_GOVERSION-}" ;;
  'env GOROOT') printf '%s\n' "\${STUB_GOROOT-}" ;;
esac
EOF
chmod +x "$work/stub-go/go"
printf '#!%s\nexit 0\n' "$BASH" >"$work/goroot/bin/gofmt"
chmod +x "$work/goroot/bin/gofmt"
cat >"$work/stub-make/make" <<EOF
#!$BASH
printf 'CLOUD=%s CLAUDE_CODE_REMOTE=%s %s\n' "\${CLOUD-unset}" "\${CLAUDE_CODE_REMOTE-unset}" "\$*" >>"$work/make.rec"
EOF
chmod +x "$work/stub-make/make"

# ---------------------------------------------------------------- the switch

base=$(dry -- check)
for v in CLAUDE_CODE_REMOTE=false CLAUDE_CODE_REMOTE=1 CLAUDE_CODE_REMOTE=; do
  [ "$(dry "$v" -- check)" = "$base" ]; ok "S1 $v is local mode"
done
for v in CLOUD=0 CLOUD=true CLOUD=; do
  [ "$(dry -- check "$v")" = "$base" ]; ok "S1 make check $v is local mode"
done
lacks "S2 local mode announces nothing" "$base" 'Cloud mode ('
lacks "S2 local mode runs no cloud check" "$base" 'cloud-preflight.sh'
[ "$(MAKEFLAGS=' -- CLOUD=1' CLAUDE_CODE_REMOTE=true PSQL_SUPER=psql dry -- check)" = "$base" ]; ok "L1 the caller's make state and cloud environment do not reach a local case"
[ "$(PG_PORT=5499 PG_CONTAINER=other-pg PG_DB=other dry -- check)" = "$base" ] &&
  [ "$(PG_PORT=5499 PG_CONTAINER=other-pg PG_DB=other dry -- check CLOUD=1)" = "$(dry -- check CLOUD=1)" ]
ok "L2 the caller's PG_PORT, PG_CONTAINER and PG_DB do not reach a case"

out=$(dry -- check CLOUD=1)
[ "$(nth "$out" 1)" = 'git config core.hooksPath .githooks' ]; ok "A1 hooks-install runs first"
[[ "$(nth "$out" 2)" == 'echo "Cloud mode (CLOUD=1): '* ]]; ok "A1 the announcement names CLOUD=1"
[ "$(nth "$out" 3)" = 'bash scripts/cloud-preflight.sh go' ]; ok "A1 the Go check follows it"
[ "$(count_of "$out" 'Cloud mode (')" -eq 1 ]; ok "A1 make check announces once"
out=$(dry CLAUDE_CODE_REMOTE=true -- check)
[[ "$(nth "$out" 2)" == 'echo "Cloud mode (CLAUDE_CODE_REMOTE=true): '* ]]; ok "A2 the announcement names CLAUDE_CODE_REMOTE=true"
out=$(dry CLAUDE_CODE_REMOTE=true -- check CLOUD=1)
[[ "$(nth "$out" 2)" == 'echo "Cloud mode (CLOUD=1 CLAUDE_CODE_REMOTE=true): '* ]]; ok "A3 the announcement names both switches"
out=$(dry CLOUD=1 -- check)
[[ "$(nth "$out" 2)" == 'echo "Cloud mode (CLOUD=1): '* ]]; ok "A4 CLOUD=1 from the environment is cloud mode"
for t in fmt lint test; do
  out=$(dry -- "$t" CLOUD=1)
  [[ "$(nth "$out" 1)" == 'echo "Cloud mode (CLOUD=1): '* ]]; ok "A5 make $t announces first"
  [ "$(nth "$out" 2)" = 'bash scripts/cloud-preflight.sh go' ]; ok "A5 make $t checks Go second"
  if [ "$t" = test ]; then
    [ "$(nth "$out" 3)" = 'bash scripts/cloud-preflight.sh env' ]; ok "A5 make test checks the environment third"
  else
    lacks "A6 make $t needs none of the six variables" "$out" 'cloud-preflight.sh env'
  fi
done

if ! probe "$work/stub-go" go; then
  fail "A7 the stub go does not resolve inside a recipe, so A7 did not run"
elif [ "$(nth "$(dry -- cloud-mode CLOUD=1)" 2)" != 'bash scripts/cloud-preflight.sh go' ]; then
  fail "A7 not run: make -n cloud-mode CLOUD=1 does not show the Go check"
else
  stub_path="$work/stub-go"
  run_make STUB_GOVERSION="go${want_go}.4" STUB_GOROOT="$work/goroot" -- cloud-mode CLOUD=1
  [ "$rc" -eq 0 ] && [ "$(count_of "$out" '')" -eq 1 ] && [[ "$out" == 'Cloud mode (CLOUD=1): '* ]]; ok "A7 cloud-mode passes on the pinned minor"
  run_make STUB_GOVERSION=go1.1.0 STUB_GOROOT="$work/goroot" -- cloud-mode CLOUD=1
  [ "$rc" -ne 0 ] && [[ "$out" == *go1.1.0* && "$out" == *"$want_go"* ]]; ok "A7 cloud-mode stops on another minor"
  unset stub_path
fi

if [ "$(dry -- cloud-env-check CLOUD=1)" != 'bash scripts/cloud-preflight.sh env' ]; then
  fail "A8 not run: make -n cloud-env-check CLOUD=1 does not show the environment check"
else
  run_make -- cloud-env-check CLOUD=1
  ok=1
  [ "$rc" -ne 0 ] || ok=0
  for n in "${names[@]}"; do
    [ "$(count_of "$out" "$n is")" -eq 1 ] || ok=0
  done
  [ "$(count_of "$out" '')" -eq 7 ] || ok=0
  [ "$(count_of "$out" 'cloud-env-check] Error 1')" -eq 1 ] || ok=0
  if [ "$ok" -eq 1 ]; then pass "A8 cloud-env-check names each unset variable"; else fail "A8 cloud-env-check: exit $rc: $out"; fi
fi

out=$(dry -- api-test CLOUD=1)
[ "$(nth "$out" 1)" = 'bash scripts/cloud-preflight.sh env' ]; ok "A9 make api-test checks the URLs first in cloud mode"
lacks "A9 make api-test runs no cloud check locally" "$(dry -- api-test)" 'cloud-preflight'
[ "$(count_of "$(dry -- test CLOUD=1)" 'cloud-preflight.sh env')" -eq 1 ]; ok "A9 make test checks the environment once"
if [ "$(nth "$out" 1)" != 'bash scripts/cloud-preflight.sh env' ]; then
  fail "A9 not run: the local api-test recipe runs the Go suite against tyre"
else
  run_make -- api-test CLOUD=1
  [ "$rc" -ne 0 ] && [[ "$out" == *TEST_DATABASE_URL* && "$out" == *TEST_ADMIN_DATABASE_URL* && "$out" == *TEST_JOB_DATABASE_URL* ]]; ok "A9 make api-test stops without the TEST_* URLs"
fi

# ---------------------------------------------------------------- the Go check

# preflight <PATH> [NAME=value ...] -- <args>: the script on that PATH alone,
# with GOTOOLCHAIN and the six variables cleared unless given; sets out, rc.
preflight() {
  local p=$1 assigns=()
  shift
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do assigns+=("$1"); shift; done
  shift
  rm -f "$work/go.rec"
  out=$(env -u GOTOOLCHAIN "${cleared[@]}" PATH="$p" "${assigns[@]}" "$BASH" "$root/scripts/cloud-preflight.sh" "$@" 2>&1)
  rc=$?
}

sg="$work/stub-go"
if ! resolves "$sg" go "$sg/go" || ! resolves "$work/empty" go ''; then
  fail "G the stub go does not resolve as each case needs, so the G cases did not run"
else
  preflight "$sg" STUB_GOVERSION="go${want_go}.4" STUB_GOROOT="$work/goroot" -- go
  [ "$rc" -eq 0 ] && [ -z "$out" ]; ok "G1 the pinned minor passes silently"
  cp "$work/go.rec" "$work/g1.rec" 2>/dev/null || : >"$work/g1.rec"
  preflight "$sg" STUB_GOVERSION=go1.1.0 STUB_GOROOT="$work/goroot" -- go
  [ "$rc" -eq 1 ] && [[ "$out" == *go1.1.0* && "$out" == *"$want_go"* && "$out" == *GOTOOLCHAIN* ]]; ok "G2 an older minor stops and names both and GOTOOLCHAIN"
  preflight "$sg" STUB_GOVERSION=go99.0.1 STUB_GOROOT="$work/goroot" -- go
  [ "$rc" -eq 1 ]; ok "G3 a newer major stops"
  preflight "$sg" STUB_GOVERSION="go${want_go}0.1" STUB_GOROOT="$work/goroot" -- go
  [ "$rc" -eq 1 ]; ok "G4 a minor that only shares a prefix stops"
  rec=$(cat "$work/g1.rec")
  [ "$(count_of "$rec" '')" -eq 2 ] && [[ "$rec" == *"GOTOOLCHAIN=unset PWD="*"/api env GOVERSION"* ]]; ok "G5 GOVERSION is read in api/ with GOTOOLCHAIN left unset"
  [[ "$rec" == *"GOTOOLCHAIN=unset PWD="*"/api env GOROOT"* ]]; ok "G5 GOROOT is read in api/ with GOTOOLCHAIN left unset"
  preflight "$sg" GOTOOLCHAIN=auto STUB_GOVERSION="go${want_go}.4" STUB_GOROOT="$work/goroot" -- go
  rec=$(cat "$work/go.rec" 2>/dev/null)
  [ "$rc" -eq 0 ] && [ "$(count_of "$rec" 'GOTOOLCHAIN=auto PWD=')" -eq 2 ]; ok "G5 the host's GOTOOLCHAIN reaches go unchanged"
  for a in '' bogus 'go env'; do
    # shellcheck disable=SC2086
    preflight "$sg" -- $a
    [ "$rc" -eq 2 ]; ok "G6 '$a' is a usage error"
  done
  preflight "$work/empty" -- go
  [ "$rc" -eq 1 ] && [[ "$out" == *'no go on PATH'* ]]; ok "G7 no go on PATH stops and says so"
  preflight "$sg" STUB_GOVERSION="go${want_go}.4" STUB_GOROOT="$work/goroot-bare" -- go
  [ "$rc" -eq 1 ] && [[ "$out" == *"$work/goroot-bare/bin/gofmt"* ]]; ok "G8 a toolchain with no gofmt stops and names the path"
  preflight "$sg" STUB_GOVERSION_RC=1 STUB_GOROOT="$work/goroot" -- go
  [ "$rc" -eq 1 ] && [[ "$out" == *'go env GOVERSION failed in api/'* ]]; ok "G9 a failed go env GOVERSION stops on its own line"
  preflight "$sg" STUB_GOVERSION="go${want_go}.4" STUB_GOROOT= -- go
  [ "$rc" -eq 1 ] && [[ "$out" == *'go env GOROOT failed in api/'* && "$out" != *'/bin/gofmt'* ]]; ok "G9 an empty GOROOT stops before any gofmt path"
fi

# ---------------------------------------------------------------- the environment check

good=(PSQL_SUPER='psql -U postgres -d tyre' PSQL_APP='psql -U app_login -d tyre'
  MIGRATE='migrate -path=db/migrations -database postgres:///tyre'
  TEST_DATABASE_URL='postgres://app_login@localhost:5433/tyre?sslmode=disable'
  TEST_ADMIN_DATABASE_URL='postgres://postgres@localhost:5433/tyre?sslmode=disable'
  TEST_JOB_DATABASE_URL='postgres://app_job@localhost:5433/tyre?sslmode=disable')
# names_only <name>: the output names that variable and no other of the six.
names_only() {
  local n
  [[ "$out" == *"$1"* && "$out" == *TyrePlatform* ]] || return 1
  for n in "${names[@]}"; do
    [ "$n" = "$1" ] || [[ "$out" != *"$n"* ]] || return 1
  done
}
preflight "$work/empty" "${good[@]}" -- env
[ "$rc" -eq 0 ] && [ -z "$out" ]; ok "E1 all six set passes silently"
for i in "${!names[@]}"; do
  n=${names[$i]}
  without=("${good[@]:0:$i}" "${good[@]:$((i + 1))}")
  preflight "$work/empty" "${without[@]}" -- env
  [ "$rc" -eq 1 ] && [ "$(count_of "$out" '')" -eq 1 ] && names_only "$n"; ok "E2 $n unset stops on one line naming it"
  preflight "$work/empty" "${without[@]}" "$n=" -- env
  [ "$rc" -eq 1 ] && names_only "$n"; ok "E3 $n empty stops naming it"
done
preflight "$work/empty" "${good[@]}" PSQL_SUPER='docker exec -i tyre-pg psql -U postgres -d tyre' -- env
[ "$rc" -eq 1 ] && names_only PSQL_SUPER; ok "E4 a docker PSQL_SUPER stops"
preflight "$work/empty" "${good[@]}" MIGRATE='MSYS_NO_PATHCONV=1 docker compose run --rm migrate -path=/migrations' -- env
[ "$rc" -eq 1 ] && names_only MIGRATE; ok "E5 docker after an assignment stops"
preflight "$work/empty" "${good[@]}" PSQL_APP='psql -h dockerhost -U app_login -d tyre' -- env
[ "$rc" -eq 0 ] && [ -z "$out" ]; ok "E6 docker inside a later word passes"
preflight "$work/empty" -- env
[ "$rc" -eq 1 ] && [ "$(count_of "$out" '')" -eq 6 ]; ok "E7 none set stops on six lines"
for n in TEST_DATABASE_URL TEST_ADMIN_DATABASE_URL TEST_JOB_DATABASE_URL; do
  preflight "$work/empty" "${good[@]}" "$n=host=localhost port=5433 user=app_login dbname=tyre sslmode=disable" -- env
  [ "$rc" -eq 1 ] && names_only "$n" && [[ "$out" == *postgres://* ]]; ok "E8 a keyword/value $n stops"
  preflight "$work/empty" "${good[@]}" "$n=postgresql://app_login@localhost:5433/tyre?sslmode=disable" -- env
  [ "$rc" -eq 0 ] && [ -z "$out" ]; ok "E12 a postgresql:// $n passes"
  preflight "$work/empty" "${good[@]}" "$n=docker exec -i tyre-pg" -- env
  [ "$rc" -eq 1 ] && names_only "$n"; ok "E9 a $n whose first word is docker stops"
  # TYRE-487 R6: pgx reads anything but a bare URL as a keyword/value DSN.
  url='postgres://app_login@localhost:5433/tyre?sslmode=disable'
  for v in "  $url" "$url sslmode=require" "$url"$'\n'"$url" "$url"$'\n'; do
    # Named first: a substitution in ok's argument would set the status it reads.
    label="E14 a $n that is more than one URL stops: $(printf '%q' "$v")"
    preflight "$work/empty" "${good[@]}" "$n=$v" -- env
    [ "$rc" -eq 1 ] && names_only "$n" && [[ "$out" == *postgres://* ]]
    ok "$label"
  done
done
preflight "$work/empty" "${good[@]}" 'PSQL_APP=PGHOST=localhost PGPORT=5433' -- env
[ "$rc" -eq 1 ] && names_only PSQL_APP && [[ "$out" == *'not a command'* ]]; ok "E10 a command of assignments alone stops"
preflight "$work/empty" "${good[@]}" 'TEST_DATABASE_URL=   ' -- env
[ "$rc" -eq 1 ] && names_only TEST_DATABASE_URL && [[ "$out" == *'unset or empty'* ]]; ok "E11 a blank URL stops as empty"
preflight "$work/empty" "${good[@]}" PSQL_APP=$'\npsql -U app_login -d tyre' -- env
[ "$rc" -eq 1 ] && names_only PSQL_APP && [[ "$out" == *'line break'* && "$out" != *'unset or empty'* ]]; ok "E13 a value that starts with a line break stops naming it"

# ---------------------------------------------------------------- the gate log

# make exports a command-line variable to a recipe, so the switch reaches the
# gate pipeline-gate-log.sh starts after it clears MAKEFLAGS (TYRE-497).
sm="$work/stub-make"
if ! probe "$sm" make || ! resolves "$sm:$PATH" make "$sm/make"; then
  fail "P the stub make does not resolve inside a recipe, so P1 to P4 did not run"
else
  # gate_log <case> <want> <target> [NAME=value ...] -- <make args>
  gate_log() {
    local label=$1 want=$2 target=$3 assigns=()
    shift 3
    while [ "$#" -gt 0 ] && [ "$1" != -- ]; do assigns+=("$1"); shift; done
    shift
    rm -f "$work/make.rec"
    env "${cleared[@]}" PATH="$sm:$PATH" "${assigns[@]}" timeout 60 "$real_make" -s -C "$root" \
      "$target" LOG="$work/$label.log" "$@" >"$work/gate.out" 2>&1
    rc=$?
    [ "$rc" -eq 0 ] && [ "$(cat "$work/make.rec" 2>/dev/null)" = "$want" ]; ok "$label make $target hands the switch to the gate"
  }
  gate_log P1 'CLOUD=1 CLAUDE_CODE_REMOTE=unset lint' pipeline-lint-log -- CLOUD=1
  gate_log P2 'CLOUD=1 CLAUDE_CODE_REMOTE=unset test' pipeline-test-log -- CLOUD=1
  gate_log P3 'CLOUD=unset CLAUDE_CODE_REMOTE=true lint' pipeline-lint-log CLAUDE_CODE_REMOTE=true --
  gate_log P4 'CLOUD=unset CLAUDE_CODE_REMOTE=true test' pipeline-test-log CLAUDE_CODE_REMOTE=true --
fi

out=$(dry CLAUDE_CODE_REMOTE=true -- guard-check)
[[ "$(tail -n 1 <<<"$out")" == *'scripts/guard-check.sh' ]]; ok "W1 guard-check ignores CLAUDE_CODE_REMOTE"
out=$(dry -- guard-check CLOUD=1)
[[ "$(tail -n 1 <<<"$out")" == *'scripts/guard-check.sh --cloud' ]]; ok "W1 guard-check reads CLOUD"

# ---------------------------------------------------------------- Postgres

# db_stubs <dir> <tool...>: stubs for the Postgres start, each recording to
# <dir>.rec. pg_isready exits the nth code of STUB_ISREADY on its nth call and
# the last one after; pg_ctlcluster exits STUB_CTL_RC; sleep returns at once.
db_stubs() {
  local dir=$1 rec="$1.rec" t
  shift
  rm -rf "$dir" "$rec"
  mkdir -p "$dir" "$rec"
  for t in "$@"; do
    case $t in
      pg_isready)
        cat >"$dir/pg_isready" <<EOF
#!$BASH
printf '%s\n' "\$*" >>"$rec/isready"
n=0
[ -f "$rec/isready.n" ] && read -r n <"$rec/isready.n"
n=\$((n + 1))
printf '%s\n' "\$n" >"$rec/isready.n"
read -ra codes <<<"\${STUB_ISREADY:-0}"
i=\$((n - 1))
[ "\$i" -lt "\${#codes[@]}" ] || i=\$((\${#codes[@]} - 1))
exit "\${codes[\$i]}"
EOF
        ;;
      pg_ctlcluster)
        cat >"$dir/pg_ctlcluster" <<EOF
#!$BASH
printf '%s\n' "\$*" >>"$rec/ctl"
exit "\${STUB_CTL_RC:-0}"
EOF
        ;;
      sleep)
        cat >"$dir/sleep" <<EOF
#!$BASH
printf '%s\n' "\$1" >>"$rec/sleep"
EOF
        ;;
    esac
    chmod +x "$dir/$t"
  done
}
# stubs_resolve <dir>: each of the three resolves to its stub, or to nothing
# when the case left it out.
stubs_resolve() {
  local t
  for t in pg_isready pg_ctlcluster sleep; do
    if [ -e "$1/$t" ]; then resolves "$1" "$t" "$1/$t" || return 1; else resolves "$1" "$t" '' || return 1; fi
  done
}
# db_case <label> <dir> [NAME=value ...] -- <args>: cloud-db-up.sh on a PATH
# of the dir's stubs alone; sets out, rc, and the three records.
db_case() {
  local label=$1 dir=$2 assigns=()
  shift 2
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do assigns+=("$1"); shift; done
  shift
  if ! stubs_resolve "$dir"; then
    fail "$label the stubs do not resolve as the case needs, so it did not run"
    return 1
  fi
  out=$(env PATH="$dir" "${assigns[@]}" "$BASH" "$root/scripts/cloud-db-up.sh" "$@" 2>&1)
  rc=$?
  isready=$(cat "$dir.rec/isready" 2>/dev/null)
  ctl=$(cat "$dir.rec/ctl" 2>/dev/null)
  slept=$(cat "$dir.rec/sleep" 2>/dev/null)
  return 0
}
all_half() { [ "$(count_of "$1" '')" -eq "$2" ] && [ "$(count_of "$1" '0.5')" -eq "$2" ]; }

d="$work/db"
db_stubs "$d" pg_isready pg_ctlcluster sleep
if db_case D1 "$d" STUB_ISREADY=0 -- 5499; then
  [ "$rc" -eq 0 ] && [ -z "$ctl" ] && [ -z "$slept" ] && [[ "$isready" == *'-h localhost'* && "$isready" == *'-p 5499'* ]]
  ok "D1 a server that answers is left alone"
fi
db_stubs "$d" pg_isready pg_ctlcluster sleep
if db_case D2 "$d" STUB_ISREADY='2 2 0' -- 5499; then
  [ "$rc" -eq 0 ] && [ "$ctl" = '16 main start' ] && all_half "$slept" 2
  ok "D2 a stopped cluster is started once and waited for"
fi
db_stubs "$d" pg_isready pg_ctlcluster sleep
if db_case D3 "$d" STUB_ISREADY='1 0' -- 5499; then
  [ "$rc" -eq 0 ] && [ -z "$ctl" ] && all_half "$slept" 1
  ok "D3 a server still starting is waited for, never started again"
fi
db_stubs "$d" pg_isready sleep
if db_case D4 "$d" STUB_ISREADY=2 -- 5499; then
  [ "$rc" -eq 1 ] && [[ "$out" == *pg_ctlcluster* && "$out" == *TyrePlatform* ]] && [ -z "$slept" ]
  ok "D4 no pg_ctlcluster stops and names it and the environment"
fi
db_stubs "$d" pg_isready pg_ctlcluster sleep
if db_case D5 "$d" STUB_ISREADY=2 STUB_CTL_RC=1 -- 5499; then
  [ "$rc" -eq 1 ] && [[ "$out" == *TyrePlatform* ]] && [ -z "$slept" ]
  ok "D5 a failed start stops and names the environment"
fi
db_stubs "$d" pg_isready pg_ctlcluster sleep
if db_case D6 "$d" STUB_ISREADY=2 -- 5499; then
  [ "$rc" -eq 1 ] && [[ "$out" == *TyrePlatform* ]] && [ "$(count_of "$ctl" '')" -eq 1 ] && [ -n "$ctl" ] && all_half "$slept" 60
  ok "D6 a server that never answers stops after 30 s of waits"
fi
db_stubs "$d" pg_ctlcluster sleep
if db_case D7 "$d" -- 5499; then
  [ "$rc" -eq 1 ] && [[ "$out" == *pg_isready* && "$out" == *TyrePlatform* ]] && [ -z "$ctl" ] && [ -z "$slept" ]
  ok "D7 no pg_isready stops and names it and the environment"
fi
for a in '' 54x '5499 5500'; do
  db_stubs "$d" pg_isready pg_ctlcluster sleep
  # shellcheck disable=SC2086
  if db_case D8 "$d" STUB_ISREADY=0 -- $a; then
    [ "$rc" -eq 2 ] && [ -z "$isready" ]
    ok "D8 '$a' is a usage error"
  fi
done

db_stubs "$d" pg_isready pg_ctlcluster sleep
if ! probe "$d" pg_isready; then
  fail "D9 the stub pg_isready does not resolve inside a recipe, so D9 did not run"
elif [ "$(nth "$(dry -- db-up CLOUD=1)" 1)" != 'bash scripts/cloud-db-up.sh 5433' ]; then
  fail "D9 not run: the local db-up recipe waits on docker for ever over a stub sleep"
else
  stub_path=$d
  run_make STUB_ISREADY=0 -- db-up CLOUD=1
  unset stub_path
  [ "$rc" -eq 0 ] && [ "$out" = 'postgres ready on 5433' ] && [[ "$(cat "$d.rec/isready" 2>/dev/null)" == *'-p 5433'* ]]
  ok "D9 make db-up CLOUD=1 finds the running server on PG_PORT"
fi
out=$(dry -- db-reset CLOUD=1)
[ "$(nth "$out" 1)" = 'bash scripts/cloud-db-up.sh 5433' ] && [ "$(nth "$out" 2)" = 'echo "postgres ready on 5433"' ]
ok "D10 db-reset starts Postgres the cloud way"
[ "$(nth "$(dry -- db-up)" 1)" = 'docker compose up -d postgres' ]
ok "D11 local db-up still runs docker"

# ---------------------------------------------------------------- the gates

skip1="SKIPPED in a cloud session: api-release-check: the check is the image's own build stage. CI runs it: Go, Release binary names no dev header."
skip2="SKIPPED in a cloud session: Bicep lint and build-params: the Bicep CLI runs from a Docker image. CI runs it: Infrastructure and workflows, Bicep and workflow lint."
skip3="SKIPPED in a cloud session: actionlint: actionlint runs from a Docker image. CI runs it: Infrastructure and workflows, Bicep and workflow lint."
skip4="SKIPPED in a cloud session: web-production: the cloud's network does not allow Playwright's Chromium download. CI runs it: Browser smoke, Production bundle under its CSP."

has "C1 local db-up runs docker" "$base" 'docker compose up -d postgres'
has_line_with "C1 local fmt runs docker" "$base" 'docker run' 'gofmt -w .'
has_line_with "C1 local gofmt check runs docker" "$base" 'docker run' "sh -c 'out=\$(gofmt -l .) || exit 1; test -z \"\$out\" || { echo \"\$out\"; echo \"run make fmt\"; exit 1; }'"
has_line_with "C1 local vet runs docker" "$base" 'docker run' 'go vet -tags devheader ./...'
has_line_with "C1 local staticcheck runs docker" "$base" 'docker run' 'go tool staticcheck -tags devheader ./...'
has_line_with "C1 local go test runs docker" "$base" 'docker run' 'go test -tags devheader ./...'
has "C1 local release check builds the image stage" "$base" 'docker build --target build --output type=cacheonly api'
has "C1 local Bicep builds its image" "$base" 'docker build -q -t tyre-bicep:'
has "C1 local actionlint runs its image" "$base" 'rhysd/actionlint'
has "C1 local provisioning test uses the container's psql" "$base" 'PSQL="docker exec -i tyre-pg psql -U postgres"'
has "C1 local web-production downloads Chromium" "$base" 'npx playwright install chromium'
lacks "C1 local mode skips nothing" "$base" 'SKIPPED in a cloud session'

for v in 'check CLOUD=1' 'CLOUD=1 check' 'CLAUDE_CODE_REMOTE=true check'; do
  case $v in
    'check CLOUD=1') out=$(dry -- check CLOUD=1) ;;
    'CLOUD=1 check') out=$(dry CLOUD=1 -- check) ;;
    *) out=$(dry CLAUDE_CODE_REMOTE=true -- check) ;;
  esac
  st=$?
  rest=$(grep -v -e '^echo "SKIPPED in a cloud session: ' -e '^echo "Cloud mode (' <<<"$out")
  [ "$st" -eq 0 ] && ! grep -qiw docker <<<"$rest" && [[ "$rest" != *'npx playwright'* ]]
  ok "C2 $v runs no docker command and no browser download"
done

cloud=$(dry -- check CLOUD=1)
selected_gofmt='"$(go env GOROOT)/bin/gofmt"'
for want in \
  "cd api && $selected_gofmt -w ." \
  "cd api && sh -c 'out=\$($selected_gofmt -l .) || exit 1; test -z \"\$out\" || { echo \"\$out\"; echo \"run make fmt\"; exit 1; }'" \
  'cd api && go vet -tags devheader ./...' \
  'cd api && go tool staticcheck -tags devheader ./...' \
  'cd api && go test -count=1 -tags devheader ./...' \
  'PSQL="psql -h localhost -p 5433 -U postgres"' \
  'PG_HOSTPORT=localhost:5433 PYTHON=' \
  'bash scripts/provision-tenant.test.sh' \
  'node scripts/check-workflow-timeouts.mjs --self-test' \
  'cd web && npm test'; do
  has "C3 the cloud run holds: $want" "$cloud" "$want"
done

lint=$(dry -- lint CLOUD=1)
[ "$(count_of "$lint" 'SKIPPED in a cloud session: ')" -eq 3 ]
ok "C4 make lint skips three"
in_order "C4 the lint skips hold CI's order" "$lint" 'go tool staticcheck' "$skip1" "$skip2" "$skip3" \
  'node scripts/check-workflow-timeouts.mjs --self-test' 'cd web && npm run format:check'
t=$(dry -- test CLOUD=1)
[ "$(count_of "$t" 'SKIPPED in a cloud session: ')" -eq 1 ]
ok "C4 make test skips one"
in_order "C4 the test skip holds its place" "$t" 'cd web && npm test' "$skip4"
in_order "C4 check runs the tools tests after the skip" "$cloud" "$skip4" 'bash scripts/deploy-gate.test.sh'
for pair in "api-release-check:$skip1" "web-production:$skip4"; do
  target=${pair%%:*}
  want=${pair#*:}
  if [ "$(dry -- "$target" CLOUD=1)" != "echo \"$want\"" ]; then
    fail "C4 not run: make -n $target CLOUD=1 is not its skip line alone, and the local recipe is real"
  else
    run_make -- "$target" CLOUD=1
    [ "$rc" -eq 0 ] && [ "$out" = "$want" ]
    ok "C4 make $target CLOUD=1 prints its skip line and passes"
  fi
done

in_order "C5 the URL check comes before the database and the Go tests" "$t" \
  'bash scripts/cloud-preflight.sh env' 'bash scripts/cloud-db-up.sh 5433' 'cd api && go test -count=1'

gofmt_lines=$(grep -F gofmt <<<"$cloud")
[ "$(count_of "$gofmt_lines" '')" -eq 2 ] && [[ "${gofmt_lines//$selected_gofmt/}" != *gofmt* ]]
ok "C6 the cloud run never calls the gofmt on PATH"

# The cloud lint's gofmt line, run on the stub go: a gofmt that fails with
# nothing on stdout, as on a file it cannot parse, fails the check.
mkdir -p "$work/goroot-lists/bin" "$work/goroot-broken/bin"
printf '#!%s\necho bad.go\n' "$BASH" >"$work/goroot-lists/bin/gofmt"
printf '#!%s\necho "bad.go:1:1: expected package" >&2\nexit 2\n' "$BASH" >"$work/goroot-broken/bin/gofmt"
chmod +x "$work/goroot-lists/bin/gofmt" "$work/goroot-broken/bin/gofmt"
check_line=$(grep -F -- ' -l .' <<<"$lint")
if [ "$(count_of "$check_line" '')" -ne 1 ] || ! resolves "$sg:$PATH" go "$sg/go"; then
  fail "C7 not run: no single gofmt check line in make -n lint CLOUD=1, or the stub go does not resolve"
else
  # fmt_check <GOROOT>: the line from the repo root with that GOROOT; sets out, rc.
  fmt_check() {
    out=$(cd "$root" && env "${cleared[@]}" PATH="$sg:$PATH" STUB_GOROOT="$1" bash -c "$check_line" 2>&1)
    rc=$?
  }
  fmt_check "$work/goroot"
  [ "$rc" -eq 0 ] && [ -z "$out" ]; ok "C7 a gofmt that lists nothing passes"
  fmt_check "$work/goroot-lists"
  [ "$rc" -eq 1 ] && [[ "$out" == *bad.go* && "$out" == *'run make fmt'* ]]; ok "C7 a gofmt that lists a file fails and names it"
  fmt_check "$work/goroot-broken"
  [ "$rc" -eq 1 ] && [[ "$out" == *'expected package'* && "$out" != *'run make fmt'* ]]; ok "C7 a gofmt that fails with nothing on stdout fails the check"
fi

# ---------------------------------------------------------------- the provisioning test's migrate

# The value the "TyrePlatform" environment sets, its binary off PATH
# (owner's cloud run, 5 Dec 2026; the spec's lead's call 13).
env_migrate='/root/go/bin/migrate -path=db/migrations -database postgres://postgres@localhost:5433/tyre?sslmode=disable'
out=$(dry MIGRATE="$env_migrate" -- check CLOUD=1)
has "M1 the environment's migrate binary reaches the provisioning test" "$out" 'MIGRATE="/root/go/bin/migrate -path=db/migrations"'
lacks "M1 the provisioning test never takes a bare migrate" "$out" 'MIGRATE="migrate '
in_order "M2 the provisioning test checks MIGRATE before it runs" "$(dry -- db-provision-test CLOUD=1)" \
  'bash scripts/cloud-db-up.sh 5433' 'bash scripts/cloud-preflight.sh migrate' 'bash scripts/provision-tenant.test.sh'
lacks "M2 the local provisioning test runs no cloud check" "$(dry -- db-provision-test)" 'cloud-preflight'

preflight "$work/empty" MIGRATE="$env_migrate" -- migrate
[ "$rc" -eq 0 ] && [ -z "$out" ]; ok "M3 a MIGRATE that starts with its binary passes silently"
for v in unset '' '   '; do
  if [ "$v" = unset ]; then preflight "$work/empty" -- migrate; else preflight "$work/empty" MIGRATE="$v" -- migrate; fi
  [ "$rc" -eq 1 ] && [ "$(count_of "$out" '')" -eq 1 ] && [[ "$out" == *MIGRATE* && "$out" == *'unset or empty'* ]]
  ok "M4 MIGRATE '$v' stops on one line naming it"
done
preflight "$work/empty" MIGRATE="MSYS_NO_PATHCONV=1 $env_migrate" -- migrate
[ "$rc" -eq 1 ] && [ "$(count_of "$out" '')" -eq 1 ] && [[ "$out" == *MIGRATE* && "$out" == *MSYS_NO_PATHCONV=1* ]]
ok "M5 a MIGRATE that starts with an assignment stops naming MIGRATE and the assignment"
preflight "$work/empty" MIGRATE='docker compose run --rm migrate -path=/migrations' -- migrate
[ "$rc" -eq 1 ] && [[ "$out" == *MIGRATE* && "$out" == *docker* ]]; ok "M5 a docker MIGRATE stops"
# The recipe takes MIGRATE's first word alone and the test runs it unquoted,
# so a word the shell would expand, unquote or wrap cannot be the binary.
for first in '~/go/bin/migrate' "'/root/go/bin/migrate'" '"/root/go/bin/migrate"' \
  'env /root/go/bin/migrate' 'timeout 600 /root/go/bin/migrate' \
  '$HOME/go/bin/migrate' '/root/$(GOBIN)/migrate' 'nice /root/go/bin/migrate' \
  'nohup /root/go/bin/migrate' 'command /root/go/bin/migrate' 'sudo /root/go/bin/migrate' \
  '/usr/bin/nice /root/go/bin/migrate'; do
  preflight "$work/empty" MIGRATE="$first -path=db/migrations" -- migrate
  word=${first%% *}
  [ "$rc" -eq 1 ] && [ "$(count_of "$out" '')" -eq 1 ] && [[ "$out" == *MIGRATE* && "$out" == *"$word"* ]]
  ok "M7 a MIGRATE that starts with $word stops naming MIGRATE and the word"
done

# A real make db-provision-test CLOUD=1 up to the test's first migrate. Each
# stub records its arguments to <name>.rec; the environment's binary, off
# PATH, records to env.rec and fails, so the test stops at step 3.
m="$work/mig"
mkdir -p "$m/path" "$m/bin"
stub() { printf '#!%s\nprintf "%%s\\n" "$*" >>"%s"\nexit %s\n' "$BASH" "$2" "$3" >"$1" && chmod +x "$1"; }
for t in pg_isready psql migrate python; do stub "$m/path/$t" "$m/$t.rec" 0; done
stub "$m/bin/migrate" "$m/env.rec" 1
if ! probe "$m/path" migrate || ! probe "$m/path" psql || ! probe "$m/path" pg_isready; then
  fail "M6 the stubs do not resolve inside a recipe, so M6 did not run"
elif [ "$(nth "$(dry -- db-provision-test CLOUD=1)" 1)" != 'bash scripts/cloud-db-up.sh 5433' ]; then
  fail "M6 not run: the local db-provision-test recipe runs docker"
else
  stub_path="$m/path"
  # m_run [MIGRATE=value]: sets out, rc and the three records.
  m_run() {
    rm -f "$m"/*.rec
    run_make PYTHON="$m/path/python" "$@" -- db-provision-test CLOUD=1
    env_rec=$(cat "$m/env.rec" 2>/dev/null)
    bare_rec=$(cat "$m/migrate.rec" 2>/dev/null)
    psql_rec=$(cat "$m/psql.rec" 2>/dev/null)
  }
  m_run MIGRATE="$m/bin/migrate -path=db/migrations -database postgres://postgres@localhost:5433/tyre?sslmode=disable"
  [ "$rc" -ne 0 ] && [[ "$out" == *'FAIL 3'* ]] && [ -z "$bare_rec" ] && [ -n "$psql_rec" ] &&
    [ "$(nth "$env_rec" 1)" = '-path=db/migrations -database postgres://postgres:postgres@localhost:5433/tyre_provision?sslmode=disable up' ]
  ok "M6 make db-provision-test CLOUD=1 runs the environment's migrate binary, off PATH"
  m_run MIGRATE="MSYS_NO_PATHCONV=1 $m/bin/migrate -path=db/migrations"
  [ "$rc" -ne 0 ] && [[ "$out" == *MIGRATE* ]] && [ -z "$env_rec$bare_rec$psql_rec" ]
  ok "M6 a MIGRATE that starts with an assignment stops before the test"
  m_run
  [ "$rc" -ne 0 ] && [[ "$out" == *MIGRATE* ]] && [ -z "$env_rec$bare_rec$psql_rec" ]
  ok "M6 an unset MIGRATE stops before the test and never runs a bare migrate"
  unset stub_path
fi

if [ "$fails" -ne 0 ]; then
  echo "$fails CLOUD PATH CASE(S) FAILED"
  exit 1
fi
echo "ALL CLOUD PATH CASES PASSED"

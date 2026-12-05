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
  -u PSQL_SUPER -u PSQL_APP -u MIGRATE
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
# Linux does not (scripts/pipeline-wait.test.sh).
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

# ---------------------------------------------------------------- the gate log

# make exports a command-line variable to a recipe, so the switch reaches the
# gate pipeline-gate-log.sh starts after it clears MAKEFLAGS (spec section 1).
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

if [ "$fails" -ne 0 ]; then
  echo "$fails CLOUD PATH CASE(S) FAILED"
  exit 1
fi
echo "ALL CLOUD PATH CASES PASSED"

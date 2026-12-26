#!/usr/bin/env bash
set -uo pipefail
. "$(dirname "$0")/cloud-test-helpers.sh"
real_make=$(command -v make)
want_go=$(sed -nE 's/^go[[:space:]]+([0-9]+\.[0-9]+).*/\1/p' "$root/api/go.mod")

dry() {
  local assigns=() rc
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do assigns+=("$1"); shift; done
  shift
  env "${cleared[@]}" "${assigns[@]}" timeout 60 "$real_make" -n -s -C "$root" "$@" >"$work/dry.out" 2>&1
  rc=$?
  tr -d '\r' <"$work/dry.out" | sed -E 's/[[:space:]]+$//'
  return "$rc"
}

run_make() {
  local assigns=()
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do assigns+=("$1"); shift; done
  shift
  env "${cleared[@]}" "${assigns[@]}" \
    timeout 60 "$real_make" -s -C "$root" "$@" >"$work/run.out" 2>&1
  rc=$?
  out=$(tr -d '\r' <"$work/run.out" | sed -E 's/[[:space:]]+$//')
}

has() { if [[ "$2" == *"$3"* ]]; then pass "$1"; else fail "$1: no line holds '$3'"; fi; }
lacks() { if [[ "$2" == *"$3"* ]]; then fail "$1: a line holds '$3'"; else pass "$1"; fi; }
line_of() {
  local n=0 l
  while IFS= read -r l; do
    n=$((n + 1))
    if [[ "$l" == *"$2"* ]]; then echo "$n"; return; fi
  done <<<"$1"
  echo 0
}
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

mkdir -p "$work/probe"
printf 'SHELL := /bin/bash\nprobe:\n\t@bash -c %s\n' "'command -v \$(TOOL)'" >"$work/probe/Makefile"
stub_resolves_in_recipe() {
  local got
  got=$(env "${cleared[@]}" PATH="$1:$PATH" timeout 60 "$real_make" -s -C "$work/probe" probe TOOL="$2" 2>&1 | tr -d '\r')
  [[ "$got" == */"${1##*/}/$2" ]]
}

stub() { printf '#!%s\nprintf "%%s\\n" "$*" >>"%s"\nexit %s\n' "$BASH" "$2" "$3" >"$1" && chmod +x "$1"; }

stub_go

# make -n does not follow check into its script, so these cases read the
# targets the script runs.
whole=(hooks-install fmt lint test tools-test)
base=$(dry -- "${whole[@]}")
for v in CLAUDE_CODE_REMOTE=false CLAUDE_CODE_REMOTE=1 CLAUDE_CODE_REMOTE=; do
  [ "$(dry "$v" -- "${whole[@]}")" = "$base" ]; ok $? "S1 $v is local mode"
done
for v in CLOUD=0 CLOUD=true CLOUD=; do
  [ "$(dry -- "${whole[@]}" "$v")" = "$base" ]; ok $? "S1 make check $v is local mode"
done
lacks "S2 local mode announces nothing" "$base" 'Cloud mode ('
lacks "S2 local mode runs no cloud check" "$base" 'cloud-preflight.sh'
[ "$(MAKEFLAGS=' -- CLOUD=1' CLAUDE_CODE_REMOTE=true PSQL_SUPER=psql dry -- "${whole[@]}")" = "$base" ]; ok $? "L1 the caller's make state and cloud environment do not reach a local case"
[ "$(PG_PORT=5499 PG_CONTAINER=other-pg PG_DB=other dry -- "${whole[@]}")" = "$base" ] &&
  [ "$(PG_PORT=5499 PG_CONTAINER=other-pg PG_DB=other dry -- "${whole[@]}" CLOUD=1)" = "$(dry -- "${whole[@]}" CLOUD=1)" ]
ok $? "L2 the caller's PG_PORT, PG_CONTAINER and PG_DB do not reach a case"

out=$(dry -- check CLOUD=1)
[ "$(nth "$out" 1)" = 'git config core.hooksPath .githooks' ]; ok $? "A1 hooks-install runs first"
[[ "$(nth "$out" 2)" == 'echo "Cloud mode (CLOUD=1): '* ]]; ok $? "A1 the announcement names CLOUD=1"
[ "$(nth "$out" 3)" = 'bash scripts/cloud-preflight.sh go' ]; ok $? "A1 the Go check follows it"
[ "$(count_of "$out" 'Cloud mode (')" -eq 1 ] && [ "$(count_of "$(dry MAKELEVEL=1 -- lint CLOUD=1)" 'Cloud mode (')" -eq 0 ]
ok $? "A1 make check announces once"
[ "$(tail -n 1 <<<"$out")" = "CHECK_CLOUD='CLOUD=1' bash scripts/check-changed.sh all" ]; ok $? "A1 make check hands every target and the cloud switch to the script"
out=$(dry CLAUDE_CODE_REMOTE=true -- check)
[[ "$(nth "$out" 2)" == 'echo "Cloud mode (CLAUDE_CODE_REMOTE=true): '* ]]; ok $? "A2 the announcement names CLAUDE_CODE_REMOTE=true"
out=$(dry CLAUDE_CODE_REMOTE=true -- check CLOUD=1)
[[ "$(nth "$out" 2)" == 'echo "Cloud mode (CLOUD=1 CLAUDE_CODE_REMOTE=true): '* ]]; ok $? "A3 the announcement names both switches"
out=$(dry CLOUD=1 -- check)
[[ "$(nth "$out" 2)" == 'echo "Cloud mode (CLOUD=1): '* ]]; ok $? "A4 CLOUD=1 from the environment is cloud mode"
out=$(dry -- check-changed)
[ "$(nth "$out" 1)" = 'git config core.hooksPath .githooks' ] && [ "$(tail -n 1 <<<"$out")" = "CHECK_CLOUD='' bash scripts/check-changed.sh" ]
ok $? "A4 make check-changed installs the hook first and lets the script choose"
for t in fmt lint test; do
  out=$(dry -- "$t" CLOUD=1)
  [[ "$(nth "$out" 1)" == 'echo "Cloud mode (CLOUD=1): '* ]]; ok $? "A5 make $t announces first"
  [ "$(nth "$out" 2)" = 'bash scripts/cloud-preflight.sh go' ]; ok $? "A5 make $t checks Go second"
  if [ "$t" = test ]; then
    [ "$(nth "$out" 3)" = 'bash scripts/cloud-preflight.sh env' ]; ok $? "A5 make test checks the environment third"
  else
    lacks "A6 make $t needs none of the six variables" "$out" 'cloud-preflight.sh env'
  fi
done

if ! stub_resolves_in_recipe "$sg" go; then
  fail "A7 the stub go does not resolve inside a recipe, so A7 did not run"
elif [ "$(nth "$(dry -- cloud-mode CLOUD=1)" 2)" != 'bash scripts/cloud-preflight.sh go' ]; then
  fail "A7 not run: make -n cloud-mode CLOUD=1 does not show the Go check"
else
  run_make PATH="$sg:$PATH" STUB_GOVERSION="go${want_go}.4" STUB_GOROOT="$work/goroot" -- cloud-mode CLOUD=1
  [ "$rc" -eq 0 ] && [ "$(count_of "$out" '')" -eq 1 ] && [[ "$out" == 'Cloud mode (CLOUD=1): '* ]]; ok $? "A7 cloud-mode passes on the pinned minor"
  run_make PATH="$sg:$PATH" STUB_GOVERSION=go1.1.0 STUB_GOROOT="$work/goroot" -- cloud-mode CLOUD=1
  [ "$rc" -ne 0 ] && [[ "$out" == *go1.1.0* && "$out" == *"$want_go"* ]]; ok $? "A7 cloud-mode stops on another minor"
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
[ "$(nth "$out" 1)" = 'bash scripts/cloud-preflight.sh env' ]; ok $? "A9 make api-test checks the URLs first in cloud mode"
lacks "A9 make api-test runs no cloud check locally" "$(dry -- api-test)" 'cloud-preflight'
[ "$(count_of "$(dry -- test CLOUD=1)" 'cloud-preflight.sh env')" -eq 1 ]; ok $? "A9 make test checks the environment once"
if [ "$(nth "$out" 1)" != 'bash scripts/cloud-preflight.sh env' ]; then
  fail "A9 not run: the local api-test recipe runs the Go suite against tyre"
else
  run_make -- api-test CLOUD=1
  [ "$rc" -ne 0 ] && [[ "$out" == *TEST_DATABASE_URL* && "$out" == *TEST_ADMIN_DATABASE_URL* && "$out" == *TEST_JOB_DATABASE_URL* ]]; ok $? "A9 make api-test stops without the TEST_* URLs"
fi

out=$(dry CLAUDE_CODE_REMOTE=true -- guard-check)
[[ "$(tail -n 1 <<<"$out")" == *'scripts/guard-check.sh' ]]; ok $? "W1 guard-check ignores CLAUDE_CODE_REMOTE"
out=$(dry -- guard-check CLOUD=1)
[[ "$(tail -n 1 <<<"$out")" == *'scripts/guard-check.sh --cloud' ]]; ok $? "W1 guard-check reads CLOUD"

d="$work/db"
mkdir -p "$d"
stub "$d/pg_isready" "$d/isready.rec" 0
if ! stub_resolves_in_recipe "$d" pg_isready; then
  fail "D9 the stub pg_isready does not resolve inside a recipe, so D9 did not run"
elif [ "$(nth "$(dry -- db-up CLOUD=1)" 1)" != 'bash scripts/cloud-db-up.sh 5433' ]; then
  fail "D9 not run: the local db-up recipe waits on docker for ever over a stub sleep"
else
  run_make PATH="$d:$PATH" -- db-up CLOUD=1
  [ "$rc" -eq 0 ] && [ "$out" = 'postgres ready on 5433' ] && [[ "$(cat "$d/isready.rec" 2>/dev/null)" == *'-p 5433'* ]]
  ok $? "D9 make db-up CLOUD=1 finds the running server on PG_PORT"
fi
out=$(dry -- db-reset CLOUD=1)
[ "$(nth "$out" 1)" = 'bash scripts/cloud-db-up.sh 5433' ] && [ "$(nth "$out" 2)" = 'echo "postgres ready on 5433"' ]
ok $? "D10 db-reset starts Postgres the cloud way"
[ "$(nth "$(dry -- db-up)" 1)" = 'docker compose up -d postgres' ]
ok $? "D11 local db-up still runs docker"

for v in 'check CLOUD=1' 'CLOUD=1 check' 'CLAUDE_CODE_REMOTE=true check'; do
  case $v in
    'check CLOUD=1') out=$(dry -- "${whole[@]}" CLOUD=1) ;;
    'CLOUD=1 check') out=$(dry CLOUD=1 -- "${whole[@]}") ;;
    *) out=$(dry CLAUDE_CODE_REMOTE=true -- "${whole[@]}") ;;
  esac
  st=$?
  rest=$(grep -v -e '^echo "SKIPPED in a cloud session: ' -e '^echo "Cloud mode (' <<<"$out")
  [ "$st" -eq 0 ] && ! grep -qiw docker <<<"$rest"
  ok $? "C2 $v runs no docker command"
done
out=$(dry -- web-production CLOUD=1)
[[ "$out" == *'playwright install --with-deps chromium'*'npm run e2e:production' ]] && [ "${out/--with-deps /}" = "$(dry -- web-production)" ]
ok $? "C3 make web-production runs in cloud mode as it does here, and gets the browser's system libraries too"
out=$(dry -- api-run CLOUD=1)
[ "$(nth "$out" 1)" = 'bash scripts/cloud-preflight.sh env' ] && ! grep -qiw docker <<<"$out" &&
  [ "$(tail -n 1 <<<"$out")" = 'cd api && DATABASE_URL="$TEST_DATABASE_URL" APP_DEV_TENANT_HEADER=1 go run -tags devheader ./cmd/api' ]
ok $? "C4 make api-run in cloud mode runs the host's Go on the environment's database"
out=$(dry -- visual-api CLOUD=1 PG_DB=tyre VISUAL_PORT=5000)
! grep -qiw docker <<<"$out" && [[ "$out" == *'DATABASE_URL="$TEST_DATABASE_URL" APP_DEV_TENANT_HEADER=1 PORT=5000 '* ]]
ok $? "C5 the visual check's API runs no docker command in cloud mode"

lint=$(dry -- lint CLOUD=1)
mkdir -p "$work/goroot-lists/bin" "$work/goroot-broken/bin"
printf '#!%s\necho bad.go\n' "$BASH" >"$work/goroot-lists/bin/gofmt"
printf '#!%s\necho "bad.go:1:1: expected package" >&2\nexit 2\n' "$BASH" >"$work/goroot-broken/bin/gofmt"
chmod +x "$work/goroot-lists/bin/gofmt" "$work/goroot-broken/bin/gofmt"
check_line=$(grep -F -- ' -l .' <<<"$lint")
if [ "$(count_of "$check_line" '')" -ne 1 ] || ! resolves "$sg:$PATH" go "$sg/go"; then
  fail "C7 not run: no single gofmt check line in make -n lint CLOUD=1, or the stub go does not resolve"
else
  fmt_check() {
    out=$(cd "$root" && env "${cleared[@]}" PATH="$sg:$PATH" STUB_GOROOT="$1" bash -c "$check_line" 2>&1)
    rc=$?
  }
  fmt_check "$work/goroot"
  [ "$rc" -eq 0 ] && [ -z "$out" ]; ok $? "C7 a gofmt that lists nothing passes"
  fmt_check "$work/goroot-lists"
  [ "$rc" -eq 1 ] && [[ "$out" == *bad.go* && "$out" == *'run make fmt'* ]]; ok $? "C7 a gofmt that lists a file fails and names it"
  fmt_check "$work/goroot-broken"
  [ "$rc" -eq 1 ] && [[ "$out" == *'expected package'* && "$out" != *'run make fmt'* ]]; ok $? "C7 a gofmt that fails with nothing on stdout fails the check"
fi

env_migrate='/root/go/bin/migrate -path=db/migrations -database postgres://postgres@localhost:5433/tyre?sslmode=disable'
out=$(dry MIGRATE="$env_migrate" -- "${whole[@]}" CLOUD=1)
has "M1 the environment's migrate binary reaches the provisioning test" "$out" 'MIGRATE="/root/go/bin/migrate -path=db/migrations"'
lacks "M1 the provisioning test never takes a bare migrate" "$out" 'MIGRATE="migrate '
in_order "M2 the provisioning test checks MIGRATE before it runs" "$(dry -- db-provision-test CLOUD=1)" \
  'bash scripts/cloud-db-up.sh 5433' 'bash scripts/cloud-preflight.sh migrate' 'bash scripts/provision-tenant.test.sh'
lacks "M2 the local provisioning test runs no cloud check" "$(dry -- db-provision-test)" 'cloud-preflight'

m="$work/mig"
mkdir -p "$m/path" "$m/bin"
stub() { printf '#!%s\nprintf "%%s\\n" "$*" >>"%s"\nexit %s\n' "$BASH" "$2" "$3" >"$1" && chmod +x "$1"; }
for t in pg_isready psql migrate python; do stub "$m/path/$t" "$m/$t.rec" 0; done
stub "$m/bin/migrate" "$m/env.rec" 1
if ! stub_resolves_in_recipe "$m/path" migrate || ! stub_resolves_in_recipe "$m/path" psql || ! stub_resolves_in_recipe "$m/path" pg_isready; then
  fail "M6 the stubs do not resolve inside a recipe, so M6 did not run"
elif [ "$(nth "$(dry -- db-provision-test CLOUD=1)" 1)" != 'bash scripts/cloud-db-up.sh 5433' ]; then
  fail "M6 not run: the local db-provision-test recipe runs docker"
else
  m_run() {
    rm -f "$m"/*.rec
    run_make PATH="$m/path:$PATH" PYTHON="$m/path/python" "$@" -- db-provision-test CLOUD=1
    env_rec=$(cat "$m/env.rec" 2>/dev/null)
    bare_rec=$(cat "$m/migrate.rec" 2>/dev/null)
    psql_rec=$(cat "$m/psql.rec" 2>/dev/null)
  }
  m_run MIGRATE="$m/bin/migrate -path=db/migrations -database postgres://postgres@localhost:5433/tyre?sslmode=disable"
  [ "$rc" -ne 0 ] && [[ "$out" == *'FAIL 3'* ]] && [ -z "$bare_rec" ] && [ -n "$psql_rec" ] &&
    [ "$(nth "$env_rec" 1)" = '-path=db/migrations -database postgres://postgres:postgres@localhost:5433/tyre_provision?sslmode=disable up' ]
  ok $? "M6 make db-provision-test CLOUD=1 runs the environment's migrate binary, off PATH"
  m_run MIGRATE="MSYS_NO_PATHCONV=1 $m/bin/migrate -path=db/migrations"
  [ "$rc" -ne 0 ] && [[ "$out" == *MIGRATE* ]] && [ -z "$env_rec$bare_rec$psql_rec" ]
  ok $? "M6 a MIGRATE that starts with an assignment stops before the test"
  m_run
  [ "$rc" -ne 0 ] && [[ "$out" == *MIGRATE* ]] && [ -z "$env_rec$bare_rec$psql_rec" ]
  ok $? "M6 an unset MIGRATE stops before the test and never runs a bare migrate"
fi

finish cloud-path

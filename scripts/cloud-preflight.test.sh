#!/usr/bin/env bash
set -uo pipefail
. "$(dirname "$0")/cloud-test-helpers.sh"
want_go=$(sed -nE 's/^go[[:space:]]+([0-9]+\.[0-9]+).*/\1/p' "$root/api/go.mod")

preflight() {
  local p=$1 assigns=()
  shift
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do assigns+=("$1"); shift; done
  shift
  rm -f "$work/go.rec"
  out=$(env -u GOTOOLCHAIN "${cleared[@]}" PATH="$p" "${assigns[@]}" "$BASH" "$root/scripts/cloud-preflight.sh" "$@" 2>&1)
  rc=$?
}

stub_go
if ! resolves "$sg" go "$sg/go" || ! resolves "$work/empty" go ''; then
  fail "G the stub go does not resolve as each case needs, so the G cases did not run"
else
  preflight "$sg" STUB_GOVERSION="go${want_go}.4" STUB_GOROOT="$work/goroot" -- go
  [ "$rc" -eq 0 ] && [ -z "$out" ]; ok $? "G1 the pinned minor passes silently"
  cp "$work/go.rec" "$work/g1.rec" 2>/dev/null || : >"$work/g1.rec"
  preflight "$sg" STUB_GOVERSION=go1.1.0 STUB_GOROOT="$work/goroot" -- go
  [ "$rc" -eq 1 ] && [[ "$out" == *go1.1.0* && "$out" == *"$want_go"* && "$out" == *GOTOOLCHAIN* ]]; ok $? "G2 an older minor stops and names both and GOTOOLCHAIN"
  preflight "$sg" STUB_GOVERSION=go99.0.1 STUB_GOROOT="$work/goroot" -- go
  [ "$rc" -eq 1 ]; ok $? "G3 a newer major stops"
  preflight "$sg" STUB_GOVERSION="go${want_go}0.1" STUB_GOROOT="$work/goroot" -- go
  [ "$rc" -eq 1 ]; ok $? "G4 a minor that only shares a prefix stops"
  rec=$(cat "$work/g1.rec")
  [ "$(count_of "$rec" '')" -eq 2 ] && [[ "$rec" == *"GOTOOLCHAIN=unset PWD="*"/api env GOVERSION"* ]]; ok $? "G5 GOVERSION is read in api/ with GOTOOLCHAIN left unset"
  [[ "$rec" == *"GOTOOLCHAIN=unset PWD="*"/api env GOROOT"* ]]; ok $? "G5 GOROOT is read in api/ with GOTOOLCHAIN left unset"
  preflight "$sg" GOTOOLCHAIN=auto STUB_GOVERSION="go${want_go}.4" STUB_GOROOT="$work/goroot" -- go
  rec=$(cat "$work/go.rec" 2>/dev/null)
  [ "$rc" -eq 0 ] && [ "$(count_of "$rec" 'GOTOOLCHAIN=auto PWD=')" -eq 2 ]; ok $? "G5 the host's GOTOOLCHAIN reaches go unchanged"
  for a in '' bogus 'go env'; do
    read -ra words <<<"$a"
    preflight "$sg" -- "${words[@]}"
    [ "$rc" -eq 2 ]; ok $? "G6 '$a' is a usage error"
  done
  preflight "$work/empty" -- go
  [ "$rc" -eq 1 ] && [[ "$out" == *'no go on PATH'* ]]; ok $? "G7 no go on PATH stops and says so"
  preflight "$sg" STUB_GOVERSION="go${want_go}.4" STUB_GOROOT="$work/goroot-bare" -- go
  [ "$rc" -eq 1 ] && [[ "$out" == *"$work/goroot-bare/bin/gofmt"* ]]; ok $? "G8 a toolchain with no gofmt stops and names the path"
  preflight "$sg" STUB_GOVERSION_RC=1 STUB_GOROOT="$work/goroot" -- go
  [ "$rc" -eq 1 ] && [[ "$out" == *'go env GOVERSION failed in api/'* ]]; ok $? "G9 a failed go env GOVERSION stops on its own line"
  preflight "$sg" STUB_GOVERSION="go${want_go}.4" STUB_GOROOT= -- go
  [ "$rc" -eq 1 ] && [[ "$out" == *'go env GOROOT failed in api/'* && "$out" != *'/bin/gofmt'* ]]; ok $? "G9 an empty GOROOT stops before any gofmt path"
fi

good=(PSQL_SUPER='psql -U postgres -d tyre' PSQL_APP='psql -U app_login -d tyre'
  MIGRATE='migrate -path=db/migrations -database postgres:///tyre'
  TEST_DATABASE_URL='postgres://app_login@localhost:5433/tyre?sslmode=disable'
  TEST_ADMIN_DATABASE_URL='postgres://postgres@localhost:5433/tyre?sslmode=disable'
  TEST_JOB_DATABASE_URL='postgres://app_job@localhost:5433/tyre?sslmode=disable')
names_only() {
  local n
  [[ "$out" == *"$1"* && "$out" == *TyrePlatform* ]] || return 1
  for n in "${names[@]}"; do
    [ "$n" = "$1" ] || [[ "$out" != *"$n"* ]] || return 1
  done
}
preflight "$work/empty" "${good[@]}" -- env
[ "$rc" -eq 0 ] && [ -z "$out" ]; ok $? "E1 all six set passes silently"
for i in "${!names[@]}"; do
  n=${names[$i]}
  without=("${good[@]:0:$i}" "${good[@]:$((i + 1))}")
  preflight "$work/empty" "${without[@]}" -- env
  [ "$rc" -eq 1 ] && [ "$(count_of "$out" '')" -eq 1 ] && names_only "$n"; ok $? "E2 $n unset stops on one line naming it"
  preflight "$work/empty" "${without[@]}" "$n=" -- env
  [ "$rc" -eq 1 ] && names_only "$n"; ok $? "E3 $n empty stops naming it"
done
preflight "$work/empty" "${good[@]}" PSQL_SUPER='docker exec -i tyre-pg psql -U postgres -d tyre' -- env
[ "$rc" -eq 1 ] && names_only PSQL_SUPER; ok $? "E4 a docker PSQL_SUPER stops"
preflight "$work/empty" "${good[@]}" MIGRATE='MSYS_NO_PATHCONV=1 docker compose run --rm migrate -path=/migrations' -- env
[ "$rc" -eq 1 ] && names_only MIGRATE; ok $? "E5 docker after an assignment stops"
preflight "$work/empty" "${good[@]}" PSQL_APP='psql -h dockerhost -U app_login -d tyre' -- env
[ "$rc" -eq 0 ] && [ -z "$out" ]; ok $? "E6 docker inside a later word passes"
preflight "$work/empty" -- env
[ "$rc" -eq 1 ] && [ "$(count_of "$out" '')" -eq 6 ]; ok $? "E7 none set stops on six lines"
for n in TEST_DATABASE_URL TEST_ADMIN_DATABASE_URL TEST_JOB_DATABASE_URL; do
  preflight "$work/empty" "${good[@]}" "$n=host=localhost port=5433 user=app_login dbname=tyre sslmode=disable" -- env
  [ "$rc" -eq 1 ] && names_only "$n" && [[ "$out" == *postgres://* ]]; ok $? "E8 a keyword/value $n stops"
  preflight "$work/empty" "${good[@]}" "$n=postgresql://app_login@localhost:5433/tyre?sslmode=disable" -- env
  [ "$rc" -eq 0 ] && [ -z "$out" ]; ok $? "E12 a postgresql:// $n passes"
  preflight "$work/empty" "${good[@]}" "$n=docker exec -i tyre-pg" -- env
  [ "$rc" -eq 1 ] && names_only "$n"; ok $? "E9 a $n whose first word is docker stops"
  url='postgres://app_login@localhost:5433/tyre?sslmode=disable'
  for v in "  $url" "$url sslmode=require" "$url"$'\n'"$url" "$url"$'\n'; do
    preflight "$work/empty" "${good[@]}" "$n=$v" -- env
    [ "$rc" -eq 1 ] && names_only "$n" && [[ "$out" == *postgres://* ]]
    ok $? "E14 a $n that is more than one URL stops: $(printf '%q' "$v")"
  done
done
preflight "$work/empty" "${good[@]}" 'PSQL_APP=PGHOST=localhost PGPORT=5433' -- env
[ "$rc" -eq 1 ] && names_only PSQL_APP && [[ "$out" == *'not a command'* ]]; ok $? "E10 a command of assignments alone stops"
preflight "$work/empty" "${good[@]}" 'TEST_DATABASE_URL=   ' -- env
[ "$rc" -eq 1 ] && names_only TEST_DATABASE_URL && [[ "$out" == *'unset or empty'* ]]; ok $? "E11 a blank URL stops as empty"
preflight "$work/empty" "${good[@]}" PSQL_APP=$'\npsql -U app_login -d tyre' -- env
[ "$rc" -eq 1 ] && names_only PSQL_APP && [[ "$out" == *'line break'* && "$out" != *'unset or empty'* ]]; ok $? "E13 a value that starts with a line break stops naming it"

env_migrate='/root/go/bin/migrate -path=db/migrations -database postgres://postgres@localhost:5433/tyre?sslmode=disable'
preflight "$work/empty" MIGRATE="$env_migrate" -- migrate
[ "$rc" -eq 0 ] && [ -z "$out" ]; ok $? "M3 a MIGRATE that starts with its binary passes silently"
for v in unset '' '   '; do
  if [ "$v" = unset ]; then preflight "$work/empty" -- migrate; else preflight "$work/empty" MIGRATE="$v" -- migrate; fi
  [ "$rc" -eq 1 ] && [ "$(count_of "$out" '')" -eq 1 ] && [[ "$out" == *MIGRATE* && "$out" == *'unset or empty'* ]]
  ok $? "M4 MIGRATE '$v' stops on one line naming it"
done
preflight "$work/empty" MIGRATE="MSYS_NO_PATHCONV=1 $env_migrate" -- migrate
[ "$rc" -eq 1 ] && [ "$(count_of "$out" '')" -eq 1 ] && [[ "$out" == *MIGRATE* && "$out" == *MSYS_NO_PATHCONV=1* ]]
ok $? "M5 a MIGRATE that starts with an assignment stops naming MIGRATE and the assignment"
preflight "$work/empty" MIGRATE='docker compose run --rm migrate -path=/migrations' -- migrate
[ "$rc" -eq 1 ] && [[ "$out" == *MIGRATE* && "$out" == *docker* ]]; ok $? "M5 a docker MIGRATE stops"
for first in '~/go/bin/migrate' "'/root/go/bin/migrate'" '"/root/go/bin/migrate"' \
  'env /root/go/bin/migrate' 'timeout 600 /root/go/bin/migrate' \
  '$HOME/go/bin/migrate' '/root/$(GOBIN)/migrate' 'nice /root/go/bin/migrate' \
  'nohup /root/go/bin/migrate' 'command /root/go/bin/migrate' 'sudo /root/go/bin/migrate' \
  '/usr/bin/nice /root/go/bin/migrate'; do
  preflight "$work/empty" MIGRATE="$first -path=db/migrations" -- migrate
  word=${first%% *}
  [ "$rc" -eq 1 ] && [ "$(count_of "$out" '')" -eq 1 ] && [[ "$out" == *MIGRATE* && "$out" == *"$word"* ]]
  ok $? "M7 a MIGRATE that starts with $word stops naming MIGRATE and the word"
done

finish cloud-preflight

#!/usr/bin/env bash
set -euo pipefail
export MSYS_NO_PATHCONV=1
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)

fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

work=$(mktemp -d)
server=""
cleanup() {
  [ -z "$server" ] || docker rm -fv "$server" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

run_make() {
  cd "$root" && env -u MAKEFLAGS -u MFLAGS -u MAKELEVEL -u CLOUD -u CLAUDE_CODE_REMOTE -u PSQL_SUPER -u PSQL_APP -u MIGRATE \
    -u PG_CONTAINER -u PG_PORT -u PG_DB make -s "$@" 2>&1 | tr -d '\r'
}

names_tyre='(-d |/|dbname=|PG_DB="|create "|drop "|database )tyre([^a-z0-9_-]|$)'
for target in db-reset db-drop db-volume db-explain db-test db-test-privileged db-routines-check db-provision-test db-shell api-test api-run \
  visual-api e2e; do
  plain=$(run_make -n "$target") || fail "make -n $target: $plain"
  named=$(run_make -n "$target" PG_DB=run_a) || fail "make -n $target PG_DB=run_a: $named"
  grep -qE "$names_tyre" <<<"$plain" || fail "$target names no database, so the next line proves nothing"
  if grep -E "$names_tyre" <<<"$named" >&2; then fail "$target still names tyre with PG_DB=run_a"; fi
  [ "$(sed 's/run_a/tyre/g' <<<"$named")" = "$plain" ] || fail "$target changes more than the name with PG_DB=run_a"
done
ok "with PG_DB set every target names that database and never tyre, and without it tyre"

published() {
  run_make --eval 'published: ; @docker compose config --format json' published "$@" | jq -r '.services.postgres.ports[].published' | tr -d '\r'
}
[ "$(published)" = 5433 ] || fail "with no PG_PORT compose publishes Postgres on $(published)"
[ "$(published PG_PORT=5499)" = 5499 ] || fail "with PG_PORT=5499 compose publishes Postgres on $(published PG_PORT=5499)"
ok "compose publishes Postgres on the port that PG_PORT names, and on 5433 without it"

mkdir "$work/bin"
for stub in curl npx npm; do printf '#!/usr/bin/env bash\n' >"$work/bin/$stub"; done
cat >"$work/bin/docker" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = ps ]; then echo "${STUB_API-}"; else printf 'PORT=8080\n%s\n' "${STUB_URL-}"; fi
EOF
cat >"$work/bin/stub-make" <<'EOF'
#!/usr/bin/env bash
echo "make $*" >"$STUB_RESET"
EOF
chmod +x "$work/bin"/*
export STUB_RESET="$work/was-reset"
e2e() { PATH="$work/bin:$PATH" STUB_API=a1 STUB_URL="DATABASE_URL=postgres://app_login:dev@tyre-pg:5432/$1?sslmode=disable" \
  run_make e2e MAKE="bash $work/bin/stub-make" "${@:2}"; }
if out=$(e2e tyre PG_DB=run_a); then fail "e2e went on beside an API on another database"; fi
[[ "$out" == *"does not use the database run_a"* && ! -e "$STUB_RESET" ]] || fail "e2e beside an API on another database said: $out"
if out=$(e2e run_a); then fail "e2e on tyre went on beside an API on another database"; fi
[ ! -e "$STUB_RESET" ] || fail "e2e reset tyre beside an API on another database"
out=$(e2e run_a PG_DB=run_a) || fail "e2e refused the API's own database: $out"
[ "$(cat "$STUB_RESET")" = "make db-reset" ] || fail "e2e did not reset the database of the API"
ok "make e2e resets the database that the API uses, and refuses any other"

image() {
  local found
  found=$(tr -d '\r' <"$root/docker-compose.yml" | sed -nE "s#^ +image: ($1.*)#\1#p")
  [[ "$found" == "$1"*@sha256:* ]] || fail "docker-compose.yml pins no single $1 image"
  echo "$found"
}
postgres=$(image postgres:)
migrator=$(image migrate/migrate:)
migrations="$root/db/migrations"
if command -v cygpath >/dev/null 2>&1; then migrations=$(cygpath -m "$migrations"); fi
label=(${CHECK_RUN:+--label "check-run=$CHECK_RUN"})
server=$(docker run -d ${label[@]+"${label[@]}"} -e POSTGRES_PASSWORD=postgres "$postgres") || fail "Postgres did not start"
sql() { docker exec -i "$server" psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -At "$@"; }
for _ in $(seq 60); do
  if sql -c "SELECT 1" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
sql -c "SELECT 1" >/dev/null || fail "Postgres did not answer"

database() { PSQL="docker exec -i $server psql -U postgres" bash "$here/database.sh" "$@" 2>&1; }
databases() { sql -c "SELECT string_agg(datname, ' ' ORDER BY datname) FROM pg_database WHERE NOT datistemplate"; }
refused() {
  local out
  if out=$(database "$@"); then fail "database.sh $* was not refused"; fi
  [[ "$out" == "database.sh: "* ]] || fail "database.sh $* failed on something else: $out"
}
runs=()
for name in run_a run_ab; do
  database create "$name" >/dev/null || fail "$name was not made"
  bash "$here/role-lock.sh" "$server" docker run --rm ${label[@]+"${label[@]}"} --network "container:$server" \
    -v "$migrations:/migrations:ro" "$migrator" -path=/migrations \
    -database "postgres://postgres:postgres@127.0.0.1:5432/$name?sslmode=disable" up >"$work/$name.log" 2>&1 &
  runs+=("$!")
done
failed=""
for run in "${runs[@]}"; do wait "$run" || failed=1; done
[ -z "$failed" ] || fail "two first migrations at once: $(cat "$work"/run_a*.log)"
ok "two databases migrate at once on a server that holds no roles yet"

database create tyre >/dev/null && database create run_a >/dev/null || fail "a database was not made"
sql -d run_a -c "CREATE TABLE kept ()" >/dev/null
database create run_a >/dev/null || fail "a database that is there was refused"
sql -d run_a -c "SELECT FROM kept" >/dev/null || fail "create replaced a database that was there"
[ "$(databases)" = "postgres run_a run_ab tyre" ] || fail "after create the server holds $(databases)"
ok "create makes a missing database and leaves one that is there"

for name in '' Run_a 'run-a' '1run' 'run_a;' "$(printf 'a%.0s' {1..41})" postgres template1 run_a_demo; do refused create "$name"; done
sql -c "CREATE DATABASE by_hand" >/dev/null
refused drop tyre
refused drop postgres
refused drop by_hand
sql -c "CREATE DATABASE run_a_demo" -c "CREATE ROLE run_a_admin CREATEROLE" -c "CREATE ROLE run_a_owner" \
  -c "GRANT app_rw TO run_a_admin WITH ADMIN TRUE, INHERIT FALSE, SET FALSE" \
  -c "SET ROLE run_a_admin" -c "GRANT app_rw TO app_login, app_job" >/dev/null
if sql -c "DROP ROLE run_a_admin" >/dev/null 2>&1; then fail "nothing holds run_a_admin, so the drop below proves little"; fi
sql -d run_a_demo -c "CREATE TABLE owned ()" -c "GRANT SELECT ON owned TO run_a_owner" >/dev/null
database drop run_a >/dev/null || fail "drop refused a database that create made"
[ "$(databases)" = "by_hand postgres run_ab tyre" ] || fail "after drop the server holds $(databases)"
[ "$(sql -c "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'run%'")" = 0 ] || fail "drop left a role of the provisioning test"
[ "$(sql -c "SELECT pg_has_role('app_login', 'app_rw', 'MEMBER') AND pg_has_role('app_job', 'app_rw', 'MEMBER')")" = t ] ||
  fail "drop took a grant that the other databases use"
database drop run_a >/dev/null || fail "a second drop failed"
ok "drop takes only what create made, with what the provisioning test left, and never tyre"

waiting() { sql -c "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted"; }
until_is() {
  for _ in $(seq 100); do
    if [ "$("$1")" = "$2" ]; then return 0; fi
    sleep 0.1
  done
  fail "$3"
}
held() { sql -c "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted"; }
bash "$here/role-lock.sh" "$server" sleep 60 &
first=$!
until_is held 1 "the first run took no lock"
bash "$here/role-lock.sh" "$server" touch "$work/second" &
second=$!
until_is waiting 1 "the second run did not wait"
[ ! -e "$work/second" ] || fail "two runs held the lock at once"
kill -9 "$first"
wait "$first" 2>/dev/null || true
wait "$second" || fail "the second run failed after the first was killed"
[ -e "$work/second" ] || fail "the second run did not run its command"
until_is held 0 "the lock outlived the runs"
ok "the second run waits for the lock, and gets it when the first is killed"

out=$(echo text | bash "$here/role-lock.sh" "$server" bash -c 'cat; exit 7') && fail "a failing command passed"
[ "$out" = text ] || fail "the command did not get its input: $out"
if bash "$here/role-lock.sh" no-such-container touch "$work/unlocked" 2>/dev/null; then fail "no server was no failure"; fi
[ ! -e "$work/unlocked" ] || fail "the command ran without the lock"
ok "the command keeps its input and its exit code, and never runs without the lock"

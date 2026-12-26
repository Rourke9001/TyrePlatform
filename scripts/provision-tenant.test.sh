#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1
: "${PSQL:?PSQL is a superuser psql command naming no database}"
: "${MIGRATE:?MIGRATE is a golang-migrate command up to -path}"
: "${PG_HOSTPORT:?PG_HOSTPORT is where migrate reaches Postgres}"
PYTHON=${PYTHON:-python3}
ROLE_LOCK=${ROLE_LOCK:-}
base=${PG_DB:-tyre}
provision=${base}_provision
demo=${base}_demo
trip=${base}_trip_migration
standin=${base}_standin
S=${base}_admin
owner=${base}_owner

work=$(mktemp -d)
if command -v cygpath >/dev/null 2>&1; then work=$(cygpath -m "$work"); fi
racer=""
racers="FROM pg_stat_activity WHERE application_name = 'm72_racer' AND datname = current_database()"
stop_racer() {
  local st=0
  [ -n "$racer" ] || return 0
  $PSQL -d "$standin" -At -c "SELECT pg_terminate_backend(pid) $racers" >/dev/null 2>&1 || true
  wait "$racer" || st=$?
  racer=""
  return "$st"
}
trap 'stop_racer || true; rm -rf "$work"' EXIT

T1=11111111-1111-1111-1111-111111111111
signins=(-v demo_admin_subject=00000000-0000-4000-8000-0000000000a1 -v demo_admin_email=demo-admin@example.invalid
  -v demo_driver_subject=00000000-0000-4000-8000-0000000000a2 -v demo_driver_email=demo-driver@example.invalid
  -v demo_controller_subject=00000000-0000-4000-8000-0000000000a3 -v demo_controller_email=demo-controller@example.invalid)
bad_signins=("${signins[@]/#demo_driver_subject=*/demo_driver_subject=not-a-uuid}")
blank_signins=("${signins[@]/#demo_driver_email=*/demo_driver_email=}")

fail() {
  echo "FAIL $1: $2" >&2
  exit 1
}

ok() { echo "ok $1: $2"; }

run() {
  local db=$1 role=$2 file=$3
  shift 3
  {
    [ "$role" = postgres ] || echo "SET ROLE $role;"
    cat "$file"
  } | $PSQL -d "$db" -v ON_ERROR_STOP=1 -q "$@"
}

must_run() {
  local step=$1 log="$work/step-$1.log"
  shift
  run "$@" >"$log" 2>&1 || {
    cat "$log" >&2
    fail "$step" "$3 did not run clean as $2"
  }
}

must_refuse() {
  local step=$1 want=$2 out
  shift 2
  if out=$(run "$@" 2>&1); then
    fail "$step" "$3 ran clean; expected a failure naming $want"
  fi
  grep -qF -- "$want" <<<"$out" || {
    printf '%s\n' "$out" >&2
    fail "$step" "$3 failed without naming $want"
  }
}

generate() {
  local log="$work/generate-$1.log" id
  $PYTHON db/seeds/provision_tenant.py "$2" "$3" >"$log" 2>&1 || {
    cat "$log" >&2
    fail "$1" "the generator refused $2"
  }
  id=$(sed -n 's/^tenant id: //p' "$log")
  [[ $id =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] ||
    fail "$1" "the generator printed no tenant id for $2"
  echo "$id"
}

super() { $PSQL -d postgres -v ON_ERROR_STOP=1 -q "$@"; }

if [ "${PROVISION_TEST_DB_ONLY:-}" != 1 ]; then
  (cd db/seeds && $PYTHON -m unittest -q test_provision_tenant test_seed_demo) ||
    fail 1 "the generator's unit tests"
  ok 1 "unit tests"
fi

(cd db/seeds && $PYTHON gen_seed_configurations.py && $PYTHON gen_seed_fixture.py &&
  $PYTHON gen_seed_demo.py) >"$work/generators.log" || fail 2 "a seed generator"

super -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$owner') THEN CREATE ROLE $owner NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END \$\$"
for db in "$demo" "$standin"; do
  super -c "DROP DATABASE IF EXISTS $db WITH (FORCE)"
done
super -c "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$S') THEN EXECUTE 'DROP OWNED BY $S'; EXECUTE 'DROP ROLE $S'; END IF; END \$\$"
super -c "DROP DATABASE IF EXISTS $provision WITH (FORCE)" -c "CREATE DATABASE $provision"
$ROLE_LOCK $MIGRATE -database "postgres://postgres:postgres@$PG_HOSTPORT/$provision?sslmode=disable" up \
  >"$work/migrate-provision.log" 2>&1 || {
  cat "$work/migrate-provision.log" >&2
  fail 3 "migrations on $provision"
}
# PostgreSQL 16 gives a non-superuser who creates a role ADMIN on it, without
# INHERIT or SET. These grants match that.
super -c "CREATE ROLE $S LOGIN NOSUPERUSER CREATEROLE CREATEDB BYPASSRLS PASSWORD 'standin'"
# A new role joins this list. If a migration then fails, fix the migration,
# never the stand-in's rights.
for r in app_rw app_login app_writer app_job; do
  super -c "GRANT $r TO $S WITH ADMIN TRUE, INHERIT FALSE, SET FALSE"
done
super -c "CREATE DATABASE $demo OWNER $S"
$MIGRATE -database "postgres://$S:standin@$PG_HOSTPORT/$demo?sslmode=disable" up \
  >"$work/migrate-demo.log" 2>&1 || {
  cat "$work/migrate-demo.log" >&2
  fail 3 "migrations on $demo as $S"
}
[ "$($PSQL -d "$demo" -At -c "SELECT relowner::regrole FROM pg_class WHERE oid = 'app.tenant'::regclass")" = "$S" ] ||
  fail 3 "the stand-in does not own $demo's tables"
for db in "$provision" "$demo"; do
  $PSQL -d "$db" -v ON_ERROR_STOP=1 -q \
    -c "GRANT USAGE ON SCHEMA app TO $owner" \
    -c "GRANT ALL ON ALL TABLES IN SCHEMA app TO $owner" \
    -c "GRANT ALL ON ALL SEQUENCES IN SCHEMA app TO $owner" \
    -c "GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO $owner"
done
[ "$(super -tAc "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = '$owner'")" = f ] ||
  fail 3 "$owner is a superuser or bypasses RLS"
ok 3 "$provision and $demo at head, $demo migrated by $S"

must_run 5 "$provision" postgres db/seeds/002_seed_configurations.sql
must_run 5 "$provision" postgres db/seeds/003_seed_fixture.sql
run "$provision" postgres db/tests/provision/fixture-counts.sql >"$work/counts-before.txt"
ok 5 "fixture loaded"

Z=$(generate 6 db/tests/provision/free.json "$work/z.sql")
probe="INSERT INTO app.configuration (tenant_id, key, value, effective_from) VALUES (app.current_tenant_id(), 'count_gate_probe', '1'::jsonb, '-infinity');"
while IFS= read -r line; do
  [ "$line" = "-- count gate" ] && printf '%s\n' "$probe"
  printf '%s\n' "$line"
done <"$work/z.sql" >"$work/z-probe.sql"
[ "$(grep -c count_gate_probe "$work/z-probe.sql")" = 1 ] || fail 6 "the probe row did not go in"
must_refuse 6 "count gate: configuration holds 27, expected 26" "$provision" postgres "$work/z-probe.sql"
ok 6 "the count gate refuses a count it did not expect"

F=$(generate 7 db/tests/provision/free.json "$work/f.sql")
must_run 7 "$provision" "$owner" "$work/f.sql"
ok 7 "free.json provisioned as $owner ($F)"

G=$(generate 8 db/tests/provision/generated.json "$work/g.sql")
must_run 8 "$provision" postgres "$work/g.sql"
ok 8 "generated.json provisioned as postgres ($G)"

must_refuse 9 tenant_pkey "$provision" postgres "$work/g.sql"
Y=$(generate 9 db/tests/provision/generated.json "$work/y.sql")
must_refuse 9 tenant_subdomain_key "$provision" postgres "$work/y.sql"
ok 9 "a second run is refused"

X=$(generate 10 db/tests/provision/fails-after-tenant.json "$work/x.sql")
must_refuse 10 warning_above_retread "$provision" "$owner" "$work/x.sql"
ok 10 "a failed run rolls back"

must_run 11 "$provision" postgres db/tests/provision/provisioned.sql \
  -v generated="$G" -v free="$F" -v absent="$Z,$X,$Y"
cat "$work/step-11.log"

run "$provision" postgres db/tests/provision/fixture-counts.sql >"$work/counts-after.txt"
[ -s "$work/counts-before.txt" ] || fail 12 "the fixture counts came back empty"
diff "$work/counts-before.txt" "$work/counts-after.txt" || fail 12 "the fixture's row counts moved"
ok 12 "fixture row counts unchanged"

must_refuse 12b tenant_pkey "$provision" postgres db/seeds/demo_tenant.sql "${signins[@]}"
run "$provision" postgres db/tests/provision/fixture-counts.sql >"$work/counts-mistaken.txt"
diff "$work/counts-before.txt" "$work/counts-mistaken.txt" || fail 12b "a mistaken demonstration load moved the fixture's row counts"
ok 12b "the demonstration file leaves a fixture tenant under its id alone"

runbook=docs/runbooks/provision-a-tenant.md
awk '/^## /{ on = /^## 5\. Activate/ } on && /^UPDATE app\.tenant$/{ found = 1 } found { sub(/;$/, ""); print } found && /^RETURNING /{ exit }' \
  "$runbook" >"$work/activate.sql"
[[ $(<"$work/activate.sql") == "UPDATE app.tenant"*"RETURNING id, name, state, history_horizon" ]] ||
  fail 13 "step 5 of $runbook holds no activation UPDATE that returns id, name, state, history_horizon"
sed "/^-- the runbook's activation$/{
r $work/activate.sql
d
}" db/tests/provision/activated.sql >"$work/activated.sql"
[ "$(grep -c '^UPDATE app.tenant$' "$work/activated.sql")" = 2 ] || fail 13 "the runbook's activation did not go in twice"
must_run 13 "$provision" postgres "$work/activated.sql" \
  -v tenant="$G" -v role=postgres -v ahead=
must_run 13 "$provision" "$owner" "$work/activated.sql" \
  -v tenant="$F" -v role="$owner" -v ahead="$G"
ok 13 "both tenants activated by the runbook's own statement, each with today where its fleet is"

must_run 14 "$provision" postgres db/tests/provision/bac-strings.sql -v expect=some
ok 14 "the probe finds BAC in the local fixture"

must_refuse 15 'needs the sign-in values' "$demo" "$owner" db/seeds/demo_tenant.sql
must_refuse 15 'needs the sign-in values' "$demo" "$owner" db/seeds/demo_tenant.sql "${blank_signins[@]}"
must_run 15 "$demo" "$owner" db/seeds/demo_tenant.sql "${signins[@]}"
must_run 15 "$demo" postgres db/tests/provision/demo.sql "${signins[@]}"
must_run 15 "$demo" postgres db/tests/provision/bac-strings.sql -v expect=none
ok 15 "demonstration tenant loaded with every number kept and no BAC name"

app="$PSQL -d 'dbname=$demo options=-crole=app_login'"
imported() { $PSQL -d "$demo" -At -c "SELECT count(*) FROM app.vehicle_odometer_reading WHERE imported"; }
odo() { make -s -o db-up import-odometer PSQL_APP="$app" T="$T1" "$@"; }
out=$(odo F=db/tests/provision/odometer-demo.csv 2>&1) || { printf '%s\n' "$out" >&2; fail 15b "the dry run exited non-zero"; }
grep -qF 'Demonstration Fleet' <<<"$out" || fail 15b "the dry run did not name the fleet"
grep -qF 'nothing was written' <<<"$out" || fail 15b "the dry run did not say it wrote nothing"
grep -Eq 'HORSE *\| *2 *\| *0 *\| *0 *\| *2026-01-05 *\| *2026-02-05 *\| *400000 *\| *420000' <<<"$out" ||
  { printf '%s\n' "$out" >&2; fail 15b "the dry run did not preview HORSE's two readings"; }
[ "$(imported)" = 0 ] || fail 15b "the dry run wrote a reading"
out=$(odo F=db/tests/provision/odometer-demo.csv COMMIT=0 2>&1) || { printf '%s\n' "$out" >&2; fail 15b "COMMIT=0 exited non-zero"; }
grep -qF 'nothing was written' <<<"$out" || fail 15b "COMMIT=0 did not run as a dry run"
[ "$(imported)" = 0 ] || fail 15b "COMMIT=0 wrote a reading"
out=$(odo F=db/tests/provision/odometer-demo.csv COMMIT=1 2>&1) || { printf '%s\n' "$out" >&2; fail 15b "the commit exited non-zero"; }
[ "$(imported)" = 2 ] || fail 15b "the commit loaded $(imported) readings, not 2"
out=$(odo F=db/tests/provision/odometer-demo.csv COMMIT=1 2>&1) || { printf '%s\n' "$out" >&2; fail 15b "a second commit exited non-zero"; }
[ "$(imported)" = 2 ] || fail 15b "a second commit changed the count to $(imported)"
if out=$(odo F=db/tests/provision/odometer-demo-refused.csv COMMIT=1 2>&1); then
  fail 15b "a refused file's commit exited 0"
fi
grep -qF "no unit in this fleet has the fleet number 'NOPE'" <<<"$out" ||
  { printf '%s\n' "$out" >&2; fail 15b "a refused file did not list its problem"; }
[ "$(imported)" = 2 ] || fail 15b "a refused file changed the count to $(imported)"
must_refuse 15b 'imported history behind its horizon' "$demo" "$owner" db/tests/provision/horizon-locked.sql
ok 15b "make import-odometer: a dry run (and COMMIT=0) shows the preview and writes nothing, a commit loads 2, a second loads none, a refused file exits non-zero, and the horizon is then fixed"

must_refuse 15c 'invalid input syntax for type uuid' "$demo" "$S" db/seeds/demo_tenant.sql "${bad_signins[@]}"
[ "$(imported)" = 2 ] || fail 15c "a refused reload changed the imported count to $(imported)"
must_run 15c "$demo" postgres db/tests/provision/demo.sql "${signins[@]}"
for _ in 1 2; do
  must_run 15c "$demo" "$S" db/seeds/demo_tenant.sql "${signins[@]}"
  must_run 15c "$demo" postgres db/tests/provision/demo.sql "${signins[@]}"
done
[ "$(imported)" = 0 ] || fail 15c "the reset left $(imported) imported odometer readings"
must_run 15c "$demo" postgres db/tests/provision/bac-strings.sql -v expect=none
ok 15c "a failed reload keeps the tenant, and two reloads as $S replace the one 15b typed into"

super -c "DROP DATABASE IF EXISTS $trip WITH (FORCE)" -c "CREATE DATABASE $trip"
$MIGRATE -database "postgres://postgres:postgres@$PG_HOSTPORT/$trip?sslmode=disable" goto 59 \
  >"$work/migrate-trip-59.log" 2>&1 || {
  cat "$work/migrate-trip-59.log" >&2
  fail 16 "migrations to 59 on $trip"
}
must_run 16 "$trip" postgres db/tests/migration/000060_before.sql
$MIGRATE -database "postgres://postgres:postgres@$PG_HOSTPORT/$trip?sslmode=disable" up \
  >"$work/migrate-trip-up.log" 2>&1 || {
  cat "$work/migrate-trip-up.log" >&2
  fail 16 "000060 on the planted database"
}
must_run 16 "$trip" postgres db/tests/migration/000060_after.sql
ok 16 "000060's data step on the shape staging holds"

t17=$SECONDS
super -c "CREATE DATABASE $standin OWNER $S"
standin_migrate() {
  $MIGRATE -database "postgres://$S:standin@$PG_HOSTPORT/$standin?sslmode=disable" "$@" \
    >"$work/migrate-standin.log" 2>&1 || {
    cat "$work/migrate-standin.log" >&2
    fail 17 "migrate $* as $S"
  }
}
data_step() {
  local n=$1
  standin_migrate goto $((10#$n - 1))
  must_run 17 "$standin" postgres "db/tests/migration/${n}_before.sql"
  standin_migrate goto $((10#$n))
  must_run 17 "$standin" postgres "db/tests/migration/${n}_after.sql"
}
catalogue72() { run "$standin" postgres db/tests/migration/000072_catalogue.sql -At; }
refuse_72() {
  local how=$1 st
  if $MIGRATE -database "postgres://$S:standin@$PG_HOSTPORT/$standin?sslmode=disable" goto 72 \
    >"$work/migrate-72-$how.log" 2>&1; then
    st=0
    stop_racer || st=$?
    if [ "$st" -ne 0 ]; then
      cat "$work/racer72.log" >&2
      fail 17 "000072 ran clean before the concurrent writer committed its count"
    fi
    fail 17 "000072 dropped inspection.tyres_created over a $how count"
  fi
  grep -qF 'holds a count on 1 rows' "$work/migrate-72-$how.log" || {
    cat "$work/migrate-72-$how.log" >&2
    fail 17 "000072 failed over a $how count, but not on its guard"
  }
  if [ -n "$racer" ]; then
    wait "$racer" || {
      cat "$work/racer72.log" >&2
      fail 17 "the concurrent writer did not commit its count"
    }
    racer=""
  fi
  standin_migrate force 71
  catalogue72 >"$work/cat72-$how.txt"
  diff "$work/cat72-71.txt" "$work/cat72-$how.txt" || fail 17 "000072's refusal over a $how count changed 71's catalogue"
  $PSQL -d "$standin" -v ON_ERROR_STOP=1 -q -c "DELETE FROM app.tenant WHERE id = md5('m72')::uuid"
}

data_step 000067
data_step 000070
standin_migrate goto 71
catalogue72 >"$work/cat72-71.txt"
must_run 17 "$standin" postgres db/tests/migration/000072_before.sql
refuse_72 held
{
  echo "BEGIN;"
  cat db/tests/migration/000072_before.sql
  echo "SET application_name = 'm72_racer';"
  cat <<'SQL'
DO $$
BEGIN
  FOR i IN 1..1200 LOOP
    IF EXISTS (SELECT 1 FROM pg_locks WHERE relation = 'app.inspection'::regclass AND NOT granted
                AND database = (SELECT oid FROM pg_database WHERE datname = current_database())) THEN
      RETURN;
    END IF;
    PERFORM pg_sleep(0.1);
  END LOOP;
  RAISE EXCEPTION 'no migration waited on app.inspection';
END $$;
COMMIT;
SQL
} >"$work/racer72.sql"
run "$standin" postgres "$work/racer72.sql" >"$work/racer72.log" 2>&1 &
racer=$!
for _ in $(seq 1 150); do
  [ "$($PSQL -d "$standin" -At -c "SELECT count(*) $racers")" = 1 ] && break
  sleep 0.2
done
[ "$($PSQL -d "$standin" -At -c "SELECT count(*) $racers")" = 1 ] || {
  cat "$work/racer72.log" >&2
  fail 17 "the concurrent writer never held its count"
}
refuse_72 raced
standin_migrate goto 72
catalogue72 >"$work/cat72-72.txt"
grep -qF 'column app.inspection.tyres_created absent' "$work/cat72-72.txt" \
  || fail 17 "000072 did not drop inspection.tyres_created once no row held a count"
data_step 000076
data_step 000078
data_step 000081
standin_migrate goto 82
must_run 17 "$standin" postgres db/tests/migration/000083_before.sql
if $MIGRATE -database "postgres://$S:standin@$PG_HOSTPORT/$standin?sslmode=disable" goto 83 >"$work/migrate-83.log" 2>&1; then
  fail 17 "000083 ran over rows that break its rules"
fi
for broken in \
  '1 rows of app.tyre_price_list hold NaN in typical_price' \
  '1 rows of app.tyre are fitted and also held at a depot' \
  '2 rows of app.tyre hold a price with no source, or a source with no price' \
  '1 rows of app.retread_job are an accepted casing with no value' \
  '1 rows of app.exception_rule hold a threshold' \
  '1 rows of app.tyre_event hold an actor_id' \
  '1 rows of app.combination_member hold a descriptor over 200 characters' \
  '1 rows of app.app_user hold a sign-in subject and no fleet' \
  '2 rows of app.tenant_consent share their fleet, purpose and instant with another'; do
  grep -qF "$broken" "$work/migrate-83.log" || {
    cat "$work/migrate-83.log" >&2
    fail 17 "000083 did not count: $broken"
  }
done
standin_migrate force 82
$PSQL -d "$standin" -v ON_ERROR_STOP=1 -q \
  -c "DELETE FROM app.tenant WHERE id = md5('m83-broken')::uuid" -c "DELETE FROM app.app_user WHERE subject = md5('m83-subject')::uuid"
standin_migrate goto 83
must_run 17 "$standin" postgres db/tests/migration/000083_after.sql
standin_migrate up
must_run 17 "$standin" postgres db/seeds/002_seed_configurations.sql
must_run 17 "$standin" postgres db/seeds/003_seed_fixture.sql
cat db/tests/helpers.sql db/tests/migration/000061_standin.sql >"$work/standin.sql"
must_run 17 "$standin" postgres "$work/standin.sql"
cat db/tests/helpers.sql db/tests/migration/000063_standin.sql >"$work/standin63.sql"
must_run 17 "$standin" postgres "$work/standin63.sql"
ok 17 "every migration up as $S, the data steps of 000067, 000070, 000076, 000078, 000081 and 000083, 000072 refused over a held count and a raced one, 000083 over rows that break each new rule, the write-list functions run as app_writer, and app_job lists every ACTIVE tenant, in $((SECONDS - t17))s"

for db in "$provision" "$demo" "$trip" "$standin"; do
  super -c "DROP DATABASE $db WITH (FORCE)"
done
super -c "DROP ROLE $owner"
super -c "DROP OWNED BY $S" -c "DROP ROLE $S"
echo "provision-tenant: all steps passed"

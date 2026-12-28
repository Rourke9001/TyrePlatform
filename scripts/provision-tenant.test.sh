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
standin_admin=${base}_admin
rls_bound=${base}_owner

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

demo_tenant=11111111-1111-1111-1111-111111111111
signins=(-v demo_admin_subject=00000000-0000-4000-8000-0000000000a1 -v demo_admin_email=demo-admin@example.invalid
  -v demo_driver_subject=00000000-0000-4000-8000-0000000000a2 -v demo_driver_email=demo-driver@example.invalid
  -v demo_controller_subject=00000000-0000-4000-8000-0000000000a3 -v demo_controller_email=demo-controller@example.invalid)
malformed_subject_signins=("${signins[@]/#demo_driver_subject=*/demo_driver_subject=not-a-uuid}")
empty_email_signins=("${signins[@]/#demo_driver_email=*/demo_driver_email=}")

fail() {
  local step=$1 problem=$2
  echo "FAIL $step: $problem" >&2
  exit 1
}

ok() {
  local step=$1 proved=$2
  echo "ok $step: $proved"
}

run_sql_as() {
  local db=$1 role=$2 file=$3
  shift 3
  {
    [ "$role" = postgres ] || echo "SET ROLE $role;"
    cat "$file"
  } | $PSQL -d "$db" -v ON_ERROR_STOP=1 -q "$@"
}

must_run() {
  local step=$1 db=$2 role=$3 file=$4 log
  shift 4
  log="$work/step-$step.log"
  run_sql_as "$db" "$role" "$file" "$@" >"$log" 2>&1 || {
    cat "$log" >&2
    fail "$step" "$file did not run clean as $role"
  }
}

must_refuse() {
  local step=$1 want=$2 db=$3 role=$4 file=$5 out
  shift 5
  if out=$(run_sql_as "$db" "$role" "$file" "$@" 2>&1); then
    fail "$step" "$file ran clean; expected a failure naming $want"
  fi
  grep -qF -- "$want" <<<"$out" || {
    printf '%s\n' "$out" >&2
    fail "$step" "$file failed without naming $want"
  }
}

generate_tenant_sql() {
  local step=$1 answers=$2 sql_file=$3 id
  local log="$work/generate-$step.log"
  $PYTHON db/seeds/provision_tenant.py "$answers" "$sql_file" >"$log" 2>&1 || {
    cat "$log" >&2
    fail "$step" "the generator refused $answers"
  }
  id=$(sed -n 's/^tenant id: //p' "$log")
  [[ $id =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] ||
    fail "$step" "the generator printed no tenant id for $answers"
  echo "$id"
}

super() { $PSQL -d postgres -v ON_ERROR_STOP=1 -q "$@"; }

fixture_counts() { run_sql_as "$provision" postgres db/tests/provision/fixture-counts.sql; }

run_unit_tests() {
  if [ "${PROVISION_TEST_DB_ONLY:-}" != 1 ]; then
    (cd db/seeds && $PYTHON -m unittest -q test_provision_tenant test_seed_demo test_seed_volume) ||
      fail 1 "the generator's unit tests"
    ok 1 "unit tests"
  fi
}

generate_seeds() {
  (cd db/seeds && $PYTHON gen_seed_configurations.py && $PYTHON gen_seed_fixture.py &&
    $PYTHON gen_seed_demo.py) >"$work/generators.log" || fail 2 "a seed generator"
}

drop_databases_and_roles() {
  local db role
  for db in "$provision" "$demo" "$trip" "$standin"; do
    super -c "DROP DATABASE IF EXISTS $db WITH (FORCE)"
  done
  for role in "$rls_bound" "$standin_admin"; do
    super -c "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$role') THEN EXECUTE 'DROP OWNED BY $role'; EXECUTE 'DROP ROLE $role'; END IF; END \$\$"
  done
}

make_databases_and_roles() {
  local db role
  super -c "CREATE ROLE $rls_bound NOLOGIN NOSUPERUSER NOBYPASSRLS"
  super -c "CREATE DATABASE $provision"
  $ROLE_LOCK $MIGRATE -database "postgres://postgres:postgres@$PG_HOSTPORT/$provision?sslmode=disable" up \
    >"$work/migrate-provision.log" 2>&1 || {
    cat "$work/migrate-provision.log" >&2
    fail 3 "migrations on $provision"
  }
  # PostgreSQL 16 gives a non-superuser who creates a role ADMIN on it, without
  # INHERIT or SET. These grants match that.
  super -c "CREATE ROLE $standin_admin LOGIN NOSUPERUSER CREATEROLE CREATEDB BYPASSRLS PASSWORD 'standin'"
  # A new role joins this list. If a migration then fails, fix the migration,
  # never the stand-in's rights.
  for role in app_rw app_login app_writer app_job; do
    super -c "GRANT $role TO $standin_admin WITH ADMIN TRUE, INHERIT FALSE, SET FALSE"
  done
  super -c "CREATE DATABASE $demo OWNER $standin_admin"
  $MIGRATE -database "postgres://$standin_admin:standin@$PG_HOSTPORT/$demo?sslmode=disable" up \
    >"$work/migrate-demo.log" 2>&1 || {
    cat "$work/migrate-demo.log" >&2
    fail 3 "migrations on $demo as $standin_admin"
  }
  [ "$($PSQL -d "$demo" -At -c "SELECT relowner::regrole FROM pg_class WHERE oid = 'app.tenant'::regclass")" = "$standin_admin" ] ||
    fail 3 "the stand-in does not own $demo's tables"
  for db in "$provision" "$demo"; do
    $PSQL -d "$db" -v ON_ERROR_STOP=1 -q \
      -c "GRANT USAGE ON SCHEMA app TO $rls_bound" \
      -c "GRANT ALL ON ALL TABLES IN SCHEMA app TO $rls_bound" \
      -c "GRANT ALL ON ALL SEQUENCES IN SCHEMA app TO $rls_bound" \
      -c "GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO $rls_bound"
  done
  [ "$(super -tAc "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = '$rls_bound'")" = f ] ||
    fail 3 "$rls_bound is a superuser or bypasses RLS"
  ok 3 "$provision and $demo at head, $demo migrated by $standin_admin"
}

load_fixture() {
  must_run 5 "$provision" postgres db/seeds/002_seed_configurations.sql
  must_run 5 "$provision" postgres db/seeds/003_seed_fixture.sql
  fixture_counts >"$work/counts-before.txt"
  ok 5 "fixture loaded"
}

refuse_an_unexpected_count() {
  local probe line
  miscounted_tenant=$(generate_tenant_sql 6 db/tests/provision/free.json "$work/z.sql")
  probe="INSERT INTO app.configuration (tenant_id, key, value, effective_from) VALUES (app.current_tenant_id(), 'count_gate_probe', '1'::jsonb, '-infinity');"
  while IFS= read -r line; do
    [ "$line" = "-- count gate" ] && printf '%s\n' "$probe"
    printf '%s\n' "$line"
  done <"$work/z.sql" >"$work/z-probe.sql"
  [ "$(grep -c count_gate_probe "$work/z-probe.sql")" = 1 ] || fail 6 "the probe row did not go in"
  must_refuse 6 "count gate: configuration holds 27, expected 26" "$provision" postgres "$work/z-probe.sql"
  ok 6 "the count gate refuses a count it did not expect"
}

provision_as_a_role_under_rls() {
  free_tenant=$(generate_tenant_sql 7 db/tests/provision/free.json "$work/f.sql")
  must_run 7 "$provision" "$rls_bound" "$work/f.sql"
  ok 7 "free.json provisioned as $rls_bound ($free_tenant)"
}

provision_as_the_superuser() {
  generated_tenant=$(generate_tenant_sql 8 db/tests/provision/generated.json "$work/g.sql")
  must_run 8 "$provision" postgres "$work/g.sql"
  ok 8 "generated.json provisioned as postgres ($generated_tenant)"
}

refuse_a_second_run() {
  must_refuse 9 tenant_pkey "$provision" postgres "$work/g.sql"
  second_tenant=$(generate_tenant_sql 9 db/tests/provision/generated.json "$work/y.sql")
  must_refuse 9 tenant_subdomain_key "$provision" postgres "$work/y.sql"
  ok 9 "a second run is refused"
}

roll_back_a_failed_run() {
  failed_tenant=$(generate_tenant_sql 10 db/tests/provision/fails-after-tenant.json "$work/x.sql")
  must_refuse 10 warning_above_retread "$provision" "$rls_bound" "$work/x.sql"
  ok 10 "a failed run rolls back"
}

check_what_was_provisioned() {
  must_run 11 "$provision" postgres db/tests/provision/provisioned.sql \
    -v generated="$generated_tenant" -v free="$free_tenant" -v absent="$miscounted_tenant,$failed_tenant,$second_tenant"
  cat "$work/step-11.log"
}

leave_the_fixture_alone() {
  fixture_counts >"$work/counts-after.txt"
  [ -s "$work/counts-before.txt" ] || fail 12 "the fixture counts came back empty"
  diff "$work/counts-before.txt" "$work/counts-after.txt" || fail 12 "the fixture's row counts moved"
  ok 12 "fixture row counts unchanged"
}

refuse_the_demonstration_over_a_fixture_tenant() {
  must_refuse 12b tenant_pkey "$provision" postgres db/seeds/demo_tenant.sql "${signins[@]}"
  fixture_counts >"$work/counts-mistaken.txt"
  diff "$work/counts-before.txt" "$work/counts-mistaken.txt" || fail 12b "a mistaken demonstration load moved the fixture's row counts"
  ok 12b "the demonstration file leaves a fixture tenant under its id alone"
}

activate_by_the_runbook() {
  local runbook=docs/runbooks/provision-a-tenant.md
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
    -v tenant="$generated_tenant" -v role=postgres -v ahead=
  must_run 13 "$provision" "$rls_bound" "$work/activated.sql" \
    -v tenant="$free_tenant" -v role="$rls_bound" -v ahead="$generated_tenant"
  ok 13 "both tenants activated by the runbook's own statement, each with today where its fleet is"
}

find_the_pilots_name_in_the_fixture() {
  must_run 14 "$provision" postgres db/tests/provision/bac-strings.sql -v expect=some
  ok 14 "the probe finds BAC in the local fixture"
}

load_the_demonstration() {
  must_refuse 15 'needs the sign-in values' "$demo" "$rls_bound" db/seeds/demo_tenant.sql
  must_refuse 15 'needs the sign-in values' "$demo" "$rls_bound" db/seeds/demo_tenant.sql "${empty_email_signins[@]}"
  must_run 15 "$demo" "$rls_bound" db/seeds/demo_tenant.sql "${signins[@]}"
  must_run 15 "$demo" postgres db/tests/provision/demo.sql "${signins[@]}"
  must_run 15 "$demo" postgres db/tests/provision/bac-strings.sql -v expect=none
  ok 15 "demonstration tenant loaded with every number kept and no BAC name"
}

imported_readings() { $PSQL -d "$demo" -At -c "SELECT count(*) FROM app.vehicle_odometer_reading WHERE imported"; }
import_odometer() {
  local psql_as_app_login="$PSQL -d 'dbname=$demo options=-crole=app_login'"
  make -s -o db-up import-odometer PSQL_APP="$psql_as_app_login" T="$demo_tenant" "$@"
}

import_odometer_readings() {
  local out
  out=$(import_odometer F=db/tests/provision/odometer-demo.csv 2>&1) || { printf '%s\n' "$out" >&2; fail 15b "the dry run exited non-zero"; }
  grep -qF 'Demonstration Fleet' <<<"$out" || fail 15b "the dry run did not name the fleet"
  grep -qF 'nothing was written' <<<"$out" || fail 15b "the dry run did not say it wrote nothing"
  grep -Eq 'HORSE *\| *2 *\| *0 *\| *0 *\| *2026-01-05 *\| *2026-02-05 *\| *400000 *\| *420000' <<<"$out" ||
    { printf '%s\n' "$out" >&2; fail 15b "the dry run did not preview HORSE's two readings"; }
  [ "$(imported_readings)" = 0 ] || fail 15b "the dry run wrote a reading"
  out=$(import_odometer F=db/tests/provision/odometer-demo.csv COMMIT=0 2>&1) || { printf '%s\n' "$out" >&2; fail 15b "COMMIT=0 exited non-zero"; }
  grep -qF 'nothing was written' <<<"$out" || fail 15b "COMMIT=0 did not run as a dry run"
  [ "$(imported_readings)" = 0 ] || fail 15b "COMMIT=0 wrote a reading"
  out=$(import_odometer F=db/tests/provision/odometer-demo.csv COMMIT=1 2>&1) || { printf '%s\n' "$out" >&2; fail 15b "the commit exited non-zero"; }
  [ "$(imported_readings)" = 2 ] || fail 15b "the commit loaded $(imported_readings) readings, not 2"
  out=$(import_odometer F=db/tests/provision/odometer-demo.csv COMMIT=1 2>&1) || { printf '%s\n' "$out" >&2; fail 15b "a second commit exited non-zero"; }
  [ "$(imported_readings)" = 2 ] || fail 15b "a second commit changed the count to $(imported_readings)"
  if out=$(import_odometer F=db/tests/provision/odometer-demo-refused.csv COMMIT=1 2>&1); then
    fail 15b "a refused file's commit exited 0"
  fi
  grep -qF "no unit in this fleet has the fleet number 'NOPE'" <<<"$out" ||
    { printf '%s\n' "$out" >&2; fail 15b "a refused file did not list its problem"; }
  [ "$(imported_readings)" = 2 ] || fail 15b "a refused file changed the count to $(imported_readings)"
  must_refuse 15b 'imported history behind its horizon' "$demo" "$rls_bound" db/tests/provision/horizon-locked.sql
  ok 15b "make import-odometer: a dry run (and COMMIT=0) shows the preview and writes nothing, a commit loads 2, a second loads none, a refused file exits non-zero, and the horizon is then fixed"
}

reload_the_demonstration() {
  must_refuse 15c 'invalid input syntax for type uuid' "$demo" "$standin_admin" db/seeds/demo_tenant.sql "${malformed_subject_signins[@]}"
  [ "$(imported_readings)" = 2 ] || fail 15c "a refused reload changed the imported count to $(imported_readings)"
  must_run 15c "$demo" postgres db/tests/provision/demo.sql "${signins[@]}"
  for _ in 1 2; do
    must_run 15c "$demo" "$standin_admin" db/seeds/demo_tenant.sql "${signins[@]}"
    must_run 15c "$demo" postgres db/tests/provision/demo.sql "${signins[@]}"
  done
  [ "$(imported_readings)" = 0 ] || fail 15c "the reset left $(imported_readings) imported odometer readings"
  must_run 15c "$demo" postgres db/tests/provision/bac-strings.sql -v expect=none
  ok 15c "a failed reload keeps the tenant, and two reloads as $standin_admin replace the one 15b typed into"
}

migrate_trips_as_staging_holds_them() {
  super -c "CREATE DATABASE $trip"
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
}

standin_migrate() {
  $MIGRATE -database "postgres://$standin_admin:standin@$PG_HOSTPORT/$standin?sslmode=disable" "$@" \
    >"$work/migrate-standin.log" 2>&1 || {
    cat "$work/migrate-standin.log" >&2
    fail 17 "migrate $* as $standin_admin"
  }
}
data_step() {
  local n=$1
  standin_migrate goto $((10#$n - 1))
  must_run 17 "$standin" postgres "db/tests/migration/${n}_before.sql"
  standin_migrate goto $((10#$n))
  must_run 17 "$standin" postgres "db/tests/migration/${n}_after.sql"
}
catalogue72() { run_sql_as "$standin" postgres db/tests/migration/000072_catalogue.sql -At; }
refuse_72() {
  local how=$1 st
  if $MIGRATE -database "postgres://$standin_admin:standin@$PG_HOSTPORT/$standin?sslmode=disable" goto 72 \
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

refuse_a_dropped_column_that_still_holds_a_count() {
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
  run_sql_as "$standin" postgres "$work/racer72.sql" >"$work/racer72.log" 2>&1 &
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
}

refuse_83_over() {
  local rows=$1 broken
  shift
  if $MIGRATE -database "postgres://$standin_admin:standin@$PG_HOSTPORT/$standin?sslmode=disable" goto 83 >"$work/migrate-83.log" 2>&1; then
    fail 17 "000083 ran over $rows"
  fi
  for broken in "$@"; do
    grep -qF "$broken" "$work/migrate-83.log" || {
      cat "$work/migrate-83.log" >&2
      fail 17 "000083 did not count: $broken"
    }
  done
  standin_migrate force 82
}

refuse_rows_that_break_a_new_rule() {
  standin_migrate goto 82
  must_run 17 "$standin" postgres db/tests/migration/000083_before.sql
  refuse_83_over 'rows that break its rules' \
    '1 rows of app.tyre_price_list hold NaN in typical_price' \
    '1 rows of app.fitment hold NaN in fitted_tread_mm' \
    '1 rows of app.fitment hold a distance and a source that disagree' \
    '1 rows of app.exception name another kind of subject' \
    '1 rows of app.tyre are fitted and also held at a depot' \
    '2 rows of app.tyre hold a price with no source, or a source with no price' \
    '1 rows of app.retread_job are an accepted casing with no value' \
    '1 rows of app.exception_rule hold a threshold' \
    '1 rows of app.tyre_event hold an actor_id' \
    '1 rows of app.combination_member hold a descriptor over 200 characters' \
    '1 rows of app.app_user hold a sign-in subject and no fleet' \
    '2 rows of app.tenant_consent share their fleet, purpose and instant with another'
  $PSQL -d "$standin" -v ON_ERROR_STOP=1 -q \
    -c "DELETE FROM app.tenant WHERE id = md5('m83-broken')::uuid" -c "DELETE FROM app.app_user WHERE subject = md5('m83-subject')::uuid"
  refuse_83_over 'settings with no value today' \
    '1 fleets have none for capture_spares' \
    '1 fleets have none for inspection_max_duration_hours'
  $PSQL -d "$standin" -v ON_ERROR_STOP=1 -q -c "DELETE FROM app.tenant WHERE id = md5('m83-unset')::uuid"
  standin_migrate goto 83
  must_run 17 "$standin" postgres db/tests/migration/000083_after.sql
}

migrate_as_the_standin() {
  local started=$SECONDS
  super -c "CREATE DATABASE $standin OWNER $standin_admin"
  data_step 000067
  data_step 000070
  refuse_a_dropped_column_that_still_holds_a_count
  data_step 000076
  data_step 000078
  data_step 000081
  refuse_rows_that_break_a_new_rule
  standin_migrate up
  must_run 17 "$standin" postgres db/seeds/002_seed_configurations.sql
  must_run 17 "$standin" postgres db/seeds/003_seed_fixture.sql
  cat db/tests/helpers.sql db/tests/migration/000061_standin.sql >"$work/standin.sql"
  must_run 17 "$standin" postgres "$work/standin.sql"
  cat db/tests/helpers.sql db/tests/migration/000063_standin.sql >"$work/standin63.sql"
  must_run 17 "$standin" postgres "$work/standin63.sql"
  ok 17 "every migration up as $standin_admin, the data steps of 000067, 000070, 000076, 000078, 000081 and 000083, 000072 refused over a held count and a raced one, 000083 over rows that break each kind of new rule and over settings with no value today, the write-list functions run as app_writer, and app_job lists every ACTIVE tenant, in $((SECONDS - started))s"
}

run_unit_tests
generate_seeds
drop_databases_and_roles
make_databases_and_roles
load_fixture
refuse_an_unexpected_count
provision_as_a_role_under_rls
provision_as_the_superuser
refuse_a_second_run
roll_back_a_failed_run
check_what_was_provisioned
leave_the_fixture_alone
refuse_the_demonstration_over_a_fixture_tenant
activate_by_the_runbook
find_the_pilots_name_in_the_fixture
load_the_demonstration
import_odometer_readings
reload_the_demonstration
migrate_trips_as_staging_holds_them
migrate_as_the_standin
drop_databases_and_roles
echo "provision-tenant: all steps passed"

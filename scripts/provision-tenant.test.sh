#!/usr/bin/env bash
# Tenant provisioning, activation and the demonstration load and its reset,
# proved on two fresh databases of their own, never tyre, so the suite's pins
# and its tenant sweep stay defined on the fixture (TYRE-374). make db-provision-test runs it
# locally and in a cloud session (TYRE-497), and the CI database job runs it
# last. Step 16 replays 000060's data step on a third (TYRE-326). A stand-in
# for tyreadmin migrates the demonstration database (TYRE-510), and step 17
# migrates a fourth as that stand-in, proves 000061 to 000063 and
# 000067 to 000081 up, down and up again there, and 000072 refused over a
# held count and over one a concurrent writer commits, and probes the daily job's tenant listing under that owner
# (TYRE-472, TYRE-99, TYRE-371, TYRE-286, TYRE-292, TYRE-434, TYRE-100, TYRE-503, TYRE-168,
# TYRE-322, TYRE-509).
#
# Environment, set by each caller:
#   PSQL         a superuser psql command naming no database; SQL goes in on
#                stdin, because the container cannot see host paths
#   MIGRATE      a golang-migrate command with its -path and no -database;
#                in a cloud session the environment's own binary, which need
#                not be on PATH (Makefile, PROVISION_MIGRATE)
#   PG_HOSTPORT  where migrate reaches Postgres
#   PYTHON       default python3
#   PROVISION_TEST_DB_ONLY=1 skips the unit tests, only to prove a database
#                check can fail on a mutation they would also catch
set -euo pipefail

cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1
: "${PSQL:?PSQL is a superuser psql command naming no database}"
: "${MIGRATE:?MIGRATE is a golang-migrate command up to -path}"
: "${PG_HOSTPORT:?PG_HOSTPORT is where migrate reaches Postgres}"
PYTHON=${PYTHON:-python3}

work=$(mktemp -d)
# With path conversion off, Git Bash hands /tmp to a native Python as is, so
# the directory is named the way Windows reads it.
if command -v cygpath >/dev/null 2>&1; then work=$(cygpath -m "$work"); fi
# Step 17's concurrent writer, a background job once it starts. It is ended
# on the server, since a killed psql leaves a running statement going until
# the server next writes to the socket; wait returns the job's own status.
racer=""
stop_racer() {
  local st=0
  [ -n "$racer" ] || return 0
  $PSQL -d tyre_standin -At -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'm72_racer'" >/dev/null 2>&1 || true
  wait "$racer" || st=$?
  racer=""
  return "$st"
}
trap 'stop_racer || true; rm -rf "$work"' EXIT

T1=11111111-1111-1111-1111-111111111111
S=tyreadmin_standin
# Made-up sign-ins for the demonstration load (TYRE-510); the real values
# stay outside the repo.
signins=(-v demo_admin_subject=00000000-0000-4000-8000-0000000000a1 -v demo_admin_email=demo-admin@example.invalid
  -v demo_driver_subject=00000000-0000-4000-8000-0000000000a2 -v demo_driver_email=demo-driver@example.invalid
  -v demo_controller_subject=00000000-0000-4000-8000-0000000000a3 -v demo_controller_email=demo-controller@example.invalid)
# The same with Demo Driver's subject mistyped, a reload that fails after its
# deletes.
bad_signins=("${signins[@]/#demo_driver_subject=*/demo_driver_subject=not-a-uuid}")
# The same with Demo Driver's email given empty, which a check for a defined
# variable alone lets through to a blank sign-in (TYRE-510, G11).
blank_signins=("${signins[@]/#demo_driver_email=*/demo_driver_email=}")

fail() {
  echo "FAIL $1: $2" >&2
  exit 1
}

ok() { echo "ok $1: $2"; }

# run <db> <role> <file> [psql args]: the file on stdin, as the role.
run() {
  local db=$1 role=$2 file=$3
  shift 3
  {
    [ "$role" = postgres ] || echo "SET ROLE $role;"
    cat "$file"
  } | $PSQL -d "$db" -v ON_ERROR_STOP=1 -q "$@"
}

# must_run <step> <db> <role> <file> [psql args]
must_run() {
  local step=$1 log="$work/step-$1.log"
  shift
  run "$@" >"$log" 2>&1 || {
    cat "$log" >&2
    fail "$step" "$3 did not run clean as $2"
  }
}

# must_refuse <step> <text> <db> <role> <file>: a failure counts only when it
# names its cause, since a malformed probe also exits non-zero.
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

# generate <step> <file> <out sql>: prints the tenant id the generator minted.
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

# 1. The generator's refusals and the demonstration file's names.
if [ "${PROVISION_TEST_DB_ONLY:-}" != 1 ]; then
  (cd db/seeds && $PYTHON -m unittest -q test_provision_tenant test_seed_demo) ||
    fail 1 "the generator's unit tests"
  ok 1 "unit tests"
fi

# 2. The fixture and the demonstration file, from the generators as they are.
(cd db/seeds && $PYTHON gen_seed_configurations.py && $PYTHON gen_seed_fixture.py &&
  $PYTHON gen_seed_demo.py) >"$work/generators.log" || fail 2 "a seed generator"

# 3. Two fresh databases at head, and a role standing in for tyreadmin.
# One statement per -c, because a multi-statement -c runs as one transaction
# and neither DROP DATABASE nor CREATE DATABASE runs inside one.
super -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'provision_owner') THEN CREATE ROLE provision_owner NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END \$\$"
# The stand-in owns tyre_demo and tyre_standin, so both go before it does.
for db in tyre_demo tyre_standin; do
  super -c "DROP DATABASE IF EXISTS $db WITH (FORCE)"
done
super -c "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$S') THEN EXECUTE 'DROP OWNED BY $S'; EXECUTE 'DROP ROLE $S'; END IF; END \$\$"
super -c "DROP DATABASE IF EXISTS tyre_provision WITH (FORCE)" -c "CREATE DATABASE tyre_provision"
$MIGRATE -database "postgres://postgres:postgres@$PG_HOSTPORT/tyre_provision?sslmode=disable" up \
  >"$work/migrate-tyre_provision.log" 2>&1 || {
  cat "$work/migrate-tyre_provision.log" >&2
  fail 3 "migrations on tyre_provision"
}
# The stand-in is shaped like tyreadmin (TYRE-472, TYRE-99, spec section 9):
# not a superuser, so PostgreSQL's ownership rules bind it as they bind
# tyreadmin. It must bypass RLS because it joins app_writer, and suite check
# 8e requires every member to. app_rw, app_login, app_writer and app_job exist
# once tyre_provision has migrated, so it gets what PostgreSQL gives a role's
# creator, as tyreadmin holds on each on Azure: ADMIN, no SET, no INHERIT
# (https://www.postgresql.org/docs/16/role-attributes.html).
# It migrates tyre_demo, as tyreadmin migrates staging, so the demonstration
# load and its reset run under staging's ownership (TYRE-510).
super -c "CREATE ROLE $S LOGIN NOSUPERUSER CREATEROLE CREATEDB BYPASSRLS PASSWORD 'standin'"
for r in app_rw app_login app_writer app_job; do
  super -c "GRANT $r TO $S WITH ADMIN TRUE, INHERIT FALSE, SET FALSE"
done
super -c "CREATE DATABASE tyre_demo OWNER $S"
$MIGRATE -database "postgres://$S:standin@$PG_HOSTPORT/tyre_demo?sslmode=disable" up \
  >"$work/migrate-tyre_demo.log" 2>&1 || {
  cat "$work/migrate-tyre_demo.log" >&2
  fail 3 "migrations on tyre_demo as $S"
}
[ "$($PSQL -d tyre_demo -At -c "SELECT relowner::regrole FROM pg_class WHERE oid = 'app.tenant'::regclass")" = "$S" ] ||
  fail 3 "the stand-in does not own tyre_demo's tables"
for db in tyre_provision tyre_demo; do
  # 4. provision_owner holds what the owning role holds in Azure but owns
  # nothing, so ENABLE binds it. Whether RLS binds tyreadmin, which owns the
  # tables, is TYRE-350, so the harness runs both kinds of role.
  $PSQL -d "$db" -v ON_ERROR_STOP=1 -q \
    -c "GRANT USAGE ON SCHEMA app TO provision_owner" \
    -c "GRANT ALL ON ALL TABLES IN SCHEMA app TO provision_owner" \
    -c "GRANT ALL ON ALL SEQUENCES IN SCHEMA app TO provision_owner" \
    -c "GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO provision_owner"
done
# A role left by a failed run is reused as it is, and one that bypassed RLS
# would pass steps 7, 10, 13 and 15 without proving anything (check 0's rule).
[ "$(super -tAc "SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = 'provision_owner'")" = f ] ||
  fail 3 "provision_owner is a superuser or bypasses RLS"
ok 3 "tyre_provision and tyre_demo at head, tyre_demo migrated by $S"

# 5. The local fixture beside the provisioned tenants, and its counts before.
must_run 5 tyre_provision postgres db/seeds/002_seed_configurations.sql
must_run 5 tyre_provision postgres db/seeds/003_seed_fixture.sql
run tyre_provision postgres db/tests/provision/fixture-counts.sql >"$work/counts-before.txt"
ok 5 "fixture loaded"

# 6. One row more than the generator wrote trips the count gate and rolls the
# tenant back.
Z=$(generate 6 db/tests/provision/free.json "$work/z.sql")
probe="INSERT INTO app.configuration (tenant_id, key, value, effective_from) VALUES (app.current_tenant_id(), 'count_gate_probe', '1'::jsonb, '-infinity');"
while IFS= read -r line; do
  [ "$line" = "-- count gate" ] && printf '%s\n' "$probe"
  printf '%s\n' "$line"
done <"$work/z.sql" >"$work/z-probe.sql"
[ "$(grep -c count_gate_probe "$work/z-probe.sql")" = 1 ] || fail 6 "the probe row did not go in"
must_refuse 6 "count gate: configuration holds 27, expected 26" tyre_provision postgres "$work/z-probe.sql"
ok 6 "the count gate refuses a count it did not expect"

# 7. Under a role that does not bypass RLS, and with the subdomain the
# rolled-back run left free.
F=$(generate 7 db/tests/provision/free.json "$work/f.sql")
must_run 7 tyre_provision provision_owner "$work/f.sql"
ok 7 "free.json provisioned as provision_owner ($F)"

# 8. As postgres, which bypasses RLS.
G=$(generate 8 db/tests/provision/generated.json "$work/g.sql")
must_run 8 tyre_provision postgres "$work/g.sql"
ok 8 "generated.json provisioned as postgres ($G)"

# 9. A committed file run again is refused on its id, and regenerated on its
# subdomain, with nothing written.
must_refuse 9 tenant_pkey tyre_provision postgres "$work/g.sql"
Y=$(generate 9 db/tests/provision/generated.json "$work/y.sql")
must_refuse 9 tenant_subdomain_key tyre_provision postgres "$work/y.sql"
ok 9 "a second run is refused"

# 10. A failure after the tenant and configuration rows leaves no tenant.
X=$(generate 10 db/tests/provision/fails-after-tenant.json "$work/x.sql")
must_refuse 10 warning_above_retread tyre_provision provision_owner "$work/x.sql"
ok 10 "a failed run rolls back"

# 11. What the two committed tenants hold, and that the refused runs left
# nothing.
must_run 11 tyre_provision postgres db/tests/provision/provisioned.sql \
  -v generated="$G" -v free="$F" -v absent="$Z,$X,$Y"
cat "$work/step-11.log"

# 12. Provisioning touched none of the fixture's rows.
run tyre_provision postgres db/tests/provision/fixture-counts.sql >"$work/counts-after.txt"
[ -s "$work/counts-before.txt" ] || fail 12 "the fixture counts came back empty"
diff "$work/counts-before.txt" "$work/counts-after.txt" || fail 12 "the fixture's row counts moved"
ok 12 "fixture row counts unchanged"

# 12b. Run where tenant 1111 is the fixture's, the demonstration file deletes
# nothing and stops on the tenant's id (TYRE-510, Lead's call 2).
must_refuse 12b tenant_pkey tyre_provision postgres db/seeds/demo_tenant.sql "${signins[@]}"
run tyre_provision postgres db/tests/provision/fixture-counts.sql >"$work/counts-mistaken.txt"
diff "$work/counts-before.txt" "$work/counts-mistaken.txt" || fail 12b "a mistaken demonstration load moved the fixture's row counts"
ok 12b "the demonstration file leaves a fixture tenant under its id alone"

# 13. Activation, as the runbook runs it, under both kinds of role. Pago Pago's
# date is a day behind Kiritimati's, so F's horizon must be the earlier one.
must_run 13 tyre_provision postgres db/tests/provision/activated.sql \
  -v tenant="$G" -v role=postgres -v ahead=
must_run 13 tyre_provision provision_owner db/tests/provision/activated.sql \
  -v tenant="$F" -v role=provision_owner -v ahead="$G"
ok 13 "both tenants activated, each with today where its fleet is"

# 14. The control for step 15, since the local fixture does name BAC.
must_run 14 tyre_provision postgres db/tests/provision/bac-strings.sql -v expect=some
ok 14 "the probe finds BAC in the local fixture"

# 15. The demonstration tenant, loaded under a role that does not bypass RLS.
must_refuse 15 'needs the sign-in values' tyre_demo provision_owner db/seeds/demo_tenant.sql
must_refuse 15 'needs the sign-in values' tyre_demo provision_owner db/seeds/demo_tenant.sql "${blank_signins[@]}"
must_run 15 tyre_demo provision_owner db/seeds/demo_tenant.sql "${signins[@]}"
must_run 15 tyre_demo postgres db/tests/provision/demo.sql "${signins[@]}"
must_run 15 tyre_demo postgres db/tests/provision/bac-strings.sql -v expect=none
ok 15 "demonstration tenant loaded with every number kept and no BAC name"

# 15b. make import-odometer end to end on the demonstration tenant, whose
# horizon is its load day (TYRE-322). The connection authenticates as the
# step's superuser and runs as app_login, so row security binds the load
# and no app_login password is needed.
app="$PSQL -d 'dbname=tyre_demo options=-crole=app_login'"
imported() { $PSQL -d tyre_demo -At -c "SELECT count(*) FROM app.vehicle_odometer_reading WHERE imported"; }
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
must_refuse 15b 'imported history behind its horizon' tyre_demo provision_owner db/tests/provision/horizon-locked.sql
ok 15b "make import-odometer: a dry run (and COMMIT=0) shows the preview and writes nothing, a commit loads 2, a second loads none, a refused file exits non-zero, and the horizon is then fixed"

# 15c. The file is its own reset (TYRE-510): a reload that fails after its
# deletes keeps the tenant 15b typed into, and two in a row, as the stand-in
# that migrated tyre_demo, replace it with every check passing after each.
must_refuse 15c 'invalid input syntax for type uuid' tyre_demo "$S" db/seeds/demo_tenant.sql "${bad_signins[@]}"
[ "$(imported)" = 2 ] || fail 15c "a refused reload changed the imported count to $(imported)"
must_run 15c tyre_demo postgres db/tests/provision/demo.sql "${signins[@]}"
for _ in 1 2; do
  must_run 15c tyre_demo "$S" db/seeds/demo_tenant.sql "${signins[@]}"
  must_run 15c tyre_demo postgres db/tests/provision/demo.sql "${signins[@]}"
done
[ "$(imported)" = 0 ] || fail 15c "the reset left $(imported) imported odometer readings"
must_run 15c tyre_demo postgres db/tests/provision/bac-strings.sql -v expect=none
ok 15c "a failed reload keeps the tenant, and two reloads as $S replace the one 15b typed into"

# 16. The trip migration replayed on the shape staging holds (TYRE-326):
# make db-reset migrates an empty schema, so only a database planted at 59
# and then migrated proves what 000060 does to today's assignments and tasks.
super -c "DROP DATABASE IF EXISTS tyre_trip_migration WITH (FORCE)" -c "CREATE DATABASE tyre_trip_migration"
$MIGRATE -database "postgres://postgres:postgres@$PG_HOSTPORT/tyre_trip_migration?sslmode=disable" goto 59 \
  >"$work/migrate-trip-59.log" 2>&1 || {
  cat "$work/migrate-trip-59.log" >&2
  fail 16 "migrations to 59 on tyre_trip_migration"
}
must_run 16 tyre_trip_migration postgres db/tests/migration/000060_before.sql
$MIGRATE -database "postgres://postgres:postgres@$PG_HOSTPORT/tyre_trip_migration?sslmode=disable" up \
  >"$work/migrate-trip-up.log" 2>&1 || {
  cat "$work/migrate-trip-up.log" >&2
  fail 16 "000060 on the planted database"
}
must_run 16 tyre_trip_migration postgres db/tests/migration/000060_after.sql
ok 16 "000060's data step on the shape staging holds"

# 17. 000061 to 000063 and 000067 to 000081 as the stand-in step 3 made.
# goto, never up, so a later migration does not move what this proves.
# The limit (TYRE-371): step 3 has already created app_job as postgres, so
# 000063 here runs only the branch of its guard that skips CREATE ROLE. A
# role that is not a superuser first creates app_job on staging's migrate.
# A second limit (TYRE-510): 000061 grants the migrating role SET and INHERIT
# on app_writer (000061:38), and a membership is the cluster's, not a
# database's. The stand-in first runs 000061 holding ADMIN alone in step 3's
# migrate of tyre_demo, so a failure there reads FAIL 3, and here it runs
# with SET already held.
t17=$SECONDS
super -c "CREATE DATABASE tyre_standin OWNER $S"
standin_migrate() {
  $MIGRATE -database "postgres://$S:standin@$PG_HOSTPORT/tyre_standin?sslmode=disable" "$@" \
    >"$work/migrate-standin.log" 2>&1 || {
    cat "$work/migrate-standin.log" >&2
    fail 17 "migrate $* as $S"
  }
}
# The catalogue reads app_writer's grants through the suite's prelude.
cat db/tests/helpers.sql db/tests/migration/000061_catalogue.sql >"$work/catalogue.sql"
standin_migrate goto 60
run tyre_standin postgres "$work/catalogue.sql" -At >"$work/cat-60.txt"
grep -q trip_well_formed "$work/cat-60.txt" || fail 17 "the baseline at 60 does not name trip_well_formed"
standin_migrate goto 61
must_run 17 tyre_standin postgres db/tests/migration/000061_after.sql
standin_migrate goto 60
run tyre_standin postgres "$work/catalogue.sql" -At >"$work/cat-down.txt"
diff "$work/cat-60.txt" "$work/cat-down.txt" || fail 17 "000061's down did not restore 60's catalogue"
standin_migrate goto 61
must_run 17 tyre_standin postgres db/tests/migration/000061_after.sql
# 000062 the same way: its down restores 61's catalogue (TYRE-99).
cat db/tests/helpers.sql db/tests/migration/000062_catalogue.sql >"$work/catalogue62.sql"
run tyre_standin postgres "$work/catalogue62.sql" -At >"$work/cat62-61.txt"
standin_migrate goto 62
run tyre_standin postgres "$work/catalogue62.sql" -At >"$work/cat62-62.txt"
grep -qF 'function app.mark_code_on_sidewall(uuid,uuid,date) owner=app_writer definer=t ' "$work/cat62-62.txt" \
  || fail 17 "000062's up did not hand app.mark_code_on_sidewall to app_writer"
standin_migrate goto 61
run tyre_standin postgres "$work/catalogue62.sql" -At >"$work/cat62-down.txt"
diff "$work/cat62-61.txt" "$work/cat62-down.txt" || fail 17 "000062's down did not restore 61's catalogue"
# 000063 the same way: its down drops the listing and keeps app_job (TYRE-371).
standin_migrate goto 62
run tyre_standin postgres db/tests/migration/000063_catalogue.sql -At >"$work/cat63-62.txt"
standin_migrate goto 63
run tyre_standin postgres db/tests/migration/000063_catalogue.sql -At >"$work/cat63-63.txt"
grep -qF "function app.active_tenant_ids() owner=$S definer=t " "$work/cat63-63.txt" \
  || fail 17 "000063's up did not make app.active_tenant_ids() a definer the migrating role owns"
standin_migrate goto 62
run tyre_standin postgres db/tests/migration/000063_catalogue.sql -At >"$work/cat63-down.txt"
diff "$work/cat63-62.txt" "$work/cat63-down.txt" || fail 17 "000063's down did not restore 62's catalogue"
# 000067 the same way: its down restores 66's seven bodies, and its up gives
# a tenant that already has removal reasons their words (TYRE-240).
standin_migrate goto 66
run tyre_standin postgres db/tests/migration/000067_catalogue.sql -At >"$work/cat67-66.txt"
must_run 17 tyre_standin postgres db/tests/migration/000067_before.sql
standin_migrate goto 67
must_run 17 tyre_standin postgres db/tests/migration/000067_after.sql
run tyre_standin postgres db/tests/migration/000067_catalogue.sql -At >"$work/cat67-67.txt"
grep -qF 'function app.place_movement(date,uuid[],uuid[],uuid[]) owner=' "$work/cat67-67.txt" \
  || fail 17 "000067's up did not create app.place_movement"
standin_migrate goto 66
run tyre_standin postgres db/tests/migration/000067_catalogue.sql -At >"$work/cat67-down.txt"
diff "$work/cat67-66.txt" "$work/cat67-down.txt" || fail 17 "000067's down did not restore 66's catalogue"
# 000068 the same way: its down restores 67's grants, constraint and
# columns on app.exception (TYRE-243, red team I3).
standin_migrate goto 67
run tyre_standin postgres db/tests/migration/000068_catalogue.sql -At >"$work/cat68-67.txt"
standin_migrate goto 68
run tyre_standin postgres db/tests/migration/000068_catalogue.sql -At >"$work/cat68-68.txt"
grep -qF 'function app.acknowledge_exception(uuid) owner=' "$work/cat68-68.txt" \
  || fail 17 "000068's up did not create app.acknowledge_exception"
standin_migrate goto 67
run tyre_standin postgres db/tests/migration/000068_catalogue.sql -At >"$work/cat68-down.txt"
diff "$work/cat68-67.txt" "$work/cat68-down.txt" || fail 17 "000068's down did not restore 67's catalogue"
# 000069 the same way: its down restores 68's grants, triggers and
# constraints on both tables (TYRE-432).
standin_migrate goto 68
run tyre_standin postgres db/tests/migration/000069_catalogue.sql -At >"$work/cat69-68.txt"
standin_migrate goto 69
run tyre_standin postgres db/tests/migration/000069_catalogue.sql -At >"$work/cat69-69.txt"
grep -qF 'trigger configuration_not_backdated enabled=O' "$work/cat69-69.txt" \
  || fail 17 "000069's up did not create configuration_not_backdated"
standin_migrate goto 68
run tyre_standin postgres db/tests/migration/000069_catalogue.sql -At >"$work/cat69-down.txt"
diff "$work/cat69-68.txt" "$work/cat69-down.txt" || fail 17 "000069's down did not restore 68's catalogue"
# 000070 the same way: its down restores 69's photo table, and its up gives
# each configured tenant the photograph keys it lacks (TYRE-152).
standin_migrate goto 69
run tyre_standin postgres db/tests/migration/000070_catalogue.sql -At >"$work/cat70-69.txt"
must_run 17 tyre_standin postgres db/tests/migration/000070_before.sql
standin_migrate goto 70
must_run 17 tyre_standin postgres db/tests/migration/000070_after.sql
run tyre_standin postgres db/tests/migration/000070_catalogue.sql -At >"$work/cat70-70.txt"
grep -qF 'trigger photo_held_to_its_reading enabled=O' "$work/cat70-70.txt"   || fail 17 "000070's up did not create photo_held_to_its_reading"
standin_migrate goto 69
run tyre_standin postgres db/tests/migration/000070_catalogue.sql -At >"$work/cat70-down.txt"
diff "$work/cat70-69.txt" "$work/cat70-down.txt" || fail 17 "000070's down did not restore 69's catalogue"
must_run 17 tyre_standin postgres db/tests/migration/000070_down.sql
# 000071 the same way: its down removes the history view (TYRE-287).
standin_migrate goto 70
run tyre_standin postgres db/tests/migration/000071_catalogue.sql -At >"$work/cat71-70.txt"
standin_migrate goto 71
run tyre_standin postgres db/tests/migration/000071_catalogue.sql -At >"$work/cat71-71.txt"
grep -qF 'view app.v_tyre_history options={security_invoker=true}' "$work/cat71-71.txt" \
  || fail 17 "000071's up did not create app.v_tyre_history"
standin_migrate goto 70
run tyre_standin postgres db/tests/migration/000071_catalogue.sql -At >"$work/cat71-down.txt"
diff "$work/cat71-70.txt" "$work/cat71-down.txt" || fail 17 "000071's down did not restore 70's catalogue"
# 000072 the same way, after its guard refuses to drop a column a row holds
# a count in (TYRE-286, rule 3). The grep reads the guard's substituted
# message: migrate prints the whole body on any failure, column name and all.
standin_migrate goto 71
run tyre_standin postgres db/tests/migration/000072_catalogue.sql -At >"$work/cat72-71.txt"
must_run 17 tyre_standin postgres db/tests/migration/000072_before.sql
if $MIGRATE -database "postgres://$S:standin@$PG_HOSTPORT/tyre_standin?sslmode=disable" goto 72 \
  >"$work/migrate-72-refused.log" 2>&1; then
  fail 17 "000072 dropped inspection.tyres_created over a row that holds a count"
fi
grep -qF 'holds a count on 1 rows' "$work/migrate-72-refused.log" || {
  cat "$work/migrate-72-refused.log" >&2
  fail 17 "000072 failed, but not on its guard"
}
standin_migrate force 71
run tyre_standin postgres db/tests/migration/000072_catalogue.sql -At >"$work/cat72-refused.txt"
diff "$work/cat72-71.txt" "$work/cat72-refused.txt" || fail 17 "000072's refused run changed 71's catalogue"
$PSQL -d tyre_standin -v ON_ERROR_STOP=1 -q -c "DELETE FROM app.tenant WHERE id = md5('m72')::uuid"
standin_migrate goto 72
run tyre_standin postgres db/tests/migration/000072_catalogue.sql -At >"$work/cat72-72.txt"
grep -qF 'view app.v_unit_tyres_fitted options={security_invoker=true}' "$work/cat72-72.txt" \
  || fail 17 "000072's up did not create app.v_unit_tyres_fitted"
grep -qF 'column app.inspection.tyres_created absent' "$work/cat72-72.txt" \
  || fail 17 "000072's up did not drop inspection.tyres_created"
standin_migrate goto 71
run tyre_standin postgres db/tests/migration/000072_catalogue.sql -At >"$work/cat72-down.txt"
diff "$work/cat72-71.txt" "$work/cat72-down.txt" || fail 17 "000072's down did not restore 71's catalogue"
# 000072's guard holds against a writer that commits a count while the
# migration runs (TYRE-286, rule 3): a second session holds the count
# uncommitted until the migration waits on app.inspection, then commits.
{
  echo "BEGIN;"
  cat db/tests/migration/000072_before.sql
  echo "SET application_name = 'm72_racer';"
  cat <<'SQL'
DO $$
BEGIN
  FOR i IN 1..1200 LOOP
    IF EXISTS (SELECT 1 FROM pg_locks WHERE relation = 'app.inspection'::regclass AND NOT granted) THEN
      RETURN;
    END IF;
    PERFORM pg_sleep(0.1);
  END LOOP;
  RAISE EXCEPTION 'no migration waited on app.inspection';
END $$;
COMMIT;
SQL
} >"$work/racer72.sql"
run tyre_standin postgres "$work/racer72.sql" >"$work/racer72.log" 2>&1 &
racer=$!
for _ in $(seq 1 150); do
  [ "$($PSQL -d tyre_standin -At -c "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'm72_racer'")" = 1 ] && break
  sleep 0.2
done
[ "$($PSQL -d tyre_standin -At -c "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'm72_racer'")" = 1 ] || {
  cat "$work/racer72.log" >&2
  fail 17 "the concurrent writer never held its count"
}
if $MIGRATE -database "postgres://$S:standin@$PG_HOSTPORT/tyre_standin?sslmode=disable" goto 72 \
  >"$work/migrate-72-raced.log" 2>&1; then
  # A racer that did not commit leaves a clean migrate meaning nothing, so
  # the racer's own status says which of the two this is.
  st=0
  stop_racer || st=$?
  if [ "$st" -ne 0 ]; then
    cat "$work/racer72.log" >&2
    fail 17 "000072 ran clean before the concurrent writer committed its count"
  fi
  fail 17 "000072 dropped inspection.tyres_created over a count a concurrent writer committed"
fi
# The guard's words first: a migrate that failed for another reason is
# reported as that, and the exit trap ends the racer rather than wait out its
# 120 s loop.
grep -qF 'holds a count on 1 rows' "$work/migrate-72-raced.log" || {
  cat "$work/migrate-72-raced.log" >&2
  fail 17 "000072 failed under a concurrent writer, but not on its guard"
}
wait "$racer" || {
  cat "$work/racer72.log" >&2
  fail 17 "the concurrent writer did not commit its count"
}
racer=""
standin_migrate force 71
run tyre_standin postgres db/tests/migration/000072_catalogue.sql -At >"$work/cat72-raced.txt"
diff "$work/cat72-71.txt" "$work/cat72-raced.txt" || fail 17 "000072's raced run changed 71's catalogue"
$PSQL -d tyre_standin -v ON_ERROR_STOP=1 -q -c "DELETE FROM app.tenant WHERE id = md5('m72')::uuid"
# 000073 the same way: its down restores 72's view and band labels (TYRE-292).
standin_migrate goto 72
run tyre_standin postgres db/tests/migration/000073_catalogue.sql -At >"$work/cat73-72.txt"
grep -qF 'band 1 lower=0 upper=5 label=0-4mm' "$work/cat73-72.txt" \
  || fail 17 "the baseline at 72 does not label the first band 0-4mm"
standin_migrate goto 73
run tyre_standin postgres db/tests/migration/000073_catalogue.sql -At >"$work/cat73-73.txt"
grep -qF 'band 1 lower=0 upper=5 label=0 to under 5 mm' "$work/cat73-73.txt" \
  || fail 17 "000073's up did not label the first band from its bounds"
grep -qF 'band 5 lower=14 upper=open label=14 mm and over' "$work/cat73-73.txt" \
  || fail 17 "000073's up did not label the open band"
grep -qF 'group_level=true' "$work/cat73-73.txt" \
  || fail 17 "000073's up did not give app.v_estate_valuation its OPERATING_GROUP level"
standin_migrate goto 72
run tyre_standin postgres db/tests/migration/000073_catalogue.sql -At >"$work/cat73-down.txt"
diff "$work/cat73-72.txt" "$work/cat73-down.txt" || fail 17 "000073's down did not restore 72's catalogue"
# 000074 the same way: its down takes back app_login's read of the version (TYRE-434).
standin_migrate goto 73
run tyre_standin postgres db/tests/migration/000074_catalogue.sql -At >"$work/cat74-73.txt"
standin_migrate goto 74
run tyre_standin postgres db/tests/migration/000074_catalogue.sql -At >"$work/cat74-74.txt"
grep -qF 'app_login:SELECT' "$work/cat74-74.txt"   || fail 17 "000074's up did not grant app_login SELECT on public.schema_migrations"
standin_migrate goto 73
run tyre_standin postgres db/tests/migration/000074_catalogue.sql -At >"$work/cat74-down.txt"
diff "$work/cat74-73.txt" "$work/cat74-down.txt" || fail 17 "000074's down did not restore 73's catalogue"
# 000075 the same way: its down drops app.transfer_tyre and restores the
# history view and the event vocabulary (TYRE-100).
standin_migrate goto 74
run tyre_standin postgres db/tests/migration/000075_catalogue.sql -At >"$work/cat75-74.txt"
standin_migrate goto 75
run tyre_standin postgres db/tests/migration/000075_catalogue.sql -At >"$work/cat75-75.txt"
grep -qF 'function app.transfer_tyre(uuid,uuid,date,text) owner=' "$work/cat75-75.txt" \
  || fail 17 "000075's up did not create app.transfer_tyre"
grep -qF 'transferred=true' "$work/cat75-75.txt" || fail 17 "000075's up did not admit TRANSFERRED"
grep -qF 'from_depot=true' "$work/cat75-75.txt" || fail 17 "000075's up did not add from_depot_name"
standin_migrate goto 74
run tyre_standin postgres db/tests/migration/000075_catalogue.sql -At >"$work/cat75-down.txt"
diff "$work/cat75-74.txt" "$work/cat75-down.txt" || fail 17 "000075's down did not restore 74's catalogue"
# 000076: the damage_types backfill keeps a tenant's own list, and the down
# drops the tyre report's record and restores the submit and the exception
# view (TYRE-448).
standin_migrate goto 75
run tyre_standin postgres db/tests/migration/000076_catalogue.sql -At >"$work/cat76-75.txt"
must_run 17 tyre_standin postgres db/tests/migration/000076_before.sql
standin_migrate goto 76
must_run 17 tyre_standin postgres db/tests/migration/000076_after.sql
run tyre_standin postgres db/tests/migration/000076_catalogue.sql -At >"$work/cat76-76.txt"
grep -qF 'view app.v_tyre_difference options={security_invoker=true}' "$work/cat76-76.txt" \
  || fail 17 "000076's up did not create app.v_tyre_difference"
standin_migrate goto 75
run tyre_standin postgres db/tests/migration/000076_catalogue.sql -At >"$work/cat76-down.txt"
diff "$work/cat76-75.txt" "$work/cat76-down.txt" || fail 17 "000076's down did not restore 75's catalogue"
must_run 17 tyre_standin postgres db/tests/migration/000076_down.sql
# 000077: the exception view pairs dual mates from the latest readings, and
# the down restores 76's view, options and grants (TYRE-503).
standin_migrate goto 76
run tyre_standin postgres db/tests/migration/000076_catalogue.sql -At >"$work/cat77-76.txt"
standin_migrate goto 77
run tyre_standin postgres db/tests/migration/000076_catalogue.sql -At >"$work/cat77-77.txt"
if diff -q "$work/cat77-76.txt" "$work/cat77-77.txt" >/dev/null; then
  fail 17 "000077's up did not change app.v_exception"
fi
grep -qF 'view app.v_exception options={security_invoker=true}' "$work/cat77-77.txt" \
  || fail 17 "000077's up lost app.v_exception's security_invoker"
standin_migrate goto 76
run tyre_standin postgres db/tests/migration/000076_catalogue.sql -At >"$work/cat77-down.txt"
diff "$work/cat77-76.txt" "$work/cat77-down.txt" || fail 17 "000077's down did not restore 76's catalogue"
# 000078: coverage counts measured km rates, the slope is numeric, and the
# forecast reads its band; the backfill keeps a tenant's own band, and the
# down restores 77's catalogue and removes only the default (TYRE-168).
standin_migrate goto 77
run tyre_standin postgres db/tests/migration/000078_catalogue.sql -At >"$work/cat78-77.txt"
must_run 17 tyre_standin postgres db/tests/migration/000078_before.sql
standin_migrate goto 78
must_run 17 tyre_standin postgres db/tests/migration/000078_after.sql
run tyre_standin postgres db/tests/migration/000078_catalogue.sql -At >"$work/cat78-78.txt"
if diff -q "$work/cat78-77.txt" "$work/cat78-78.txt" >/dev/null; then
  fail 17 "000078's up did not change the coverage view, the forecast or its two functions"
fi
grep -qF 'view app.v_distance_coverage options={security_invoker=true}' "$work/cat78-78.txt" \
  || fail 17 "000078's up lost app.v_distance_coverage's security_invoker"
grep -qF 'view app.v_removal_forecast options={security_invoker=true}' "$work/cat78-78.txt" \
  || fail 17 "000078's up lost app.v_removal_forecast's security_invoker"
grep -F 'predicted_threshold_range' "$work/cat78-78.txt" | grep -qF 'config={"search_path=app, pg_temp"}' \
  || fail 17 "000078's up lost app.predicted_threshold_range's search_path pin"
standin_migrate goto 77
run tyre_standin postgres db/tests/migration/000078_catalogue.sql -At >"$work/cat78-down.txt"
diff "$work/cat78-77.txt" "$work/cat78-down.txt" || fail 17 "000078's down did not restore 77's catalogue"
must_run 17 tyre_standin postgres db/tests/migration/000078_down.sql
# 000079: the odometer import, manual entry and the horizon lock, which
# binds this owner too; the down drops all twelve routines and the trigger
# (TYRE-322).
standin_migrate goto 78
run tyre_standin postgres db/tests/migration/000079_catalogue.sql -At >"$work/cat79-78.txt"
standin_migrate goto 79
must_run 17 tyre_standin "$S" db/tests/migration/000079_after.sql
run tyre_standin postgres db/tests/migration/000079_catalogue.sql -At >"$work/cat79-79.txt"
grep -qF 'trigger history_horizon_locked enabled=O' "$work/cat79-79.txt" \
  || fail 17 "000079's up did not create the trigger history_horizon_locked"
grep -F 'odometer_import_commit' "$work/cat79-79.txt" | grep -qF 'config={"search_path=app, pg_temp"}' \
  || fail 17 "000079's up lost app.odometer_import_commit's search_path pin"
standin_migrate goto 78
run tyre_standin postgres db/tests/migration/000079_catalogue.sql -At >"$work/cat79-down.txt"
diff "$work/cat79-78.txt" "$work/cat79-down.txt" || fail 17 "000079's down did not restore 78's catalogue"
# 000080: every odometer write queues on its unit's row before the order
# check, and the down restores 79's triggers (TYRE-322 R1, TYRE-505).
standin_migrate goto 79
run tyre_standin postgres db/tests/migration/000080_catalogue.sql -At >"$work/cat80-79.txt"
standin_migrate goto 80
run tyre_standin postgres db/tests/migration/000080_catalogue.sql -At >"$work/cat80-80.txt"
grep -qF 'trigger odometer_history_queued enabled=O' "$work/cat80-80.txt" \
  || fail 17 "000080's up did not create the trigger odometer_history_queued"
grep -F 'queue_odometer_writers' "$work/cat80-80.txt" | grep -qF 'config={"search_path=app, pg_temp"}' \
  || fail 17 "000080's up lost app.queue_odometer_writers's search_path pin"
standin_migrate goto 79
run tyre_standin postgres db/tests/migration/000080_catalogue.sql -At >"$work/cat80-down.txt"
diff "$work/cat80-79.txt" "$work/cat80-down.txt" || fail 17 "000080's down did not restore 79's catalogue"
# 000081: one rule for where an odometer reading may fall, the trigger and
# the import asking it, and the cohort view; the backfill keeps a tenant's
# own window, and the down restores 80's catalogue and removes only the
# rows its backfill wrote (TYRE-509).
standin_migrate goto 80
run tyre_standin postgres db/tests/migration/000081_catalogue.sql -At >"$work/cat81-80.txt"
must_run 17 tyre_standin postgres db/tests/migration/000081_before.sql
standin_migrate goto 81
must_run 17 tyre_standin postgres db/tests/migration/000081_after.sql
run tyre_standin postgres db/tests/migration/000081_catalogue.sql -At >"$work/cat81-81.txt"
if diff -q "$work/cat81-80.txt" "$work/cat81-81.txt" >/dev/null; then
  fail 17 "000081's up did not change the odometer routines or the cohort view"
fi
grep -qF 'view app.v_cohort_wear_rate options={security_invoker=true}' "$work/cat81-81.txt" \
  || fail 17 "000081's up lost app.v_cohort_wear_rate's security_invoker"
grep -F 'odometer_bounds' "$work/cat81-81.txt" | grep -qF 'config={"search_path=app, pg_temp"}' \
  || fail 17 "000081's up lost app.odometer_bounds's search_path pin"
grep -F 'capture_odometer' "$work/cat81-81.txt" | grep -qF 'config={"search_path=app, pg_temp"}' \
  || fail 17 "000081's up lost app.capture_odometer's search_path pin"
standin_migrate goto 80
run tyre_standin postgres db/tests/migration/000081_catalogue.sql -At >"$work/cat81-down.txt"
diff "$work/cat81-80.txt" "$work/cat81-down.txt" || fail 17 "000081's down did not restore 80's catalogue"
must_run 17 tyre_standin postgres db/tests/migration/000081_down.sql
standin_migrate up
must_run 17 tyre_standin postgres db/seeds/002_seed_configurations.sql
must_run 17 tyre_standin postgres db/seeds/003_seed_fixture.sql
cat db/tests/helpers.sql db/tests/migration/000061_standin.sql >"$work/standin.sql"
must_run 17 tyre_standin postgres "$work/standin.sql"
cat db/tests/helpers.sql db/tests/migration/000063_standin.sql >"$work/standin63.sql"
must_run 17 tyre_standin postgres "$work/standin63.sql"
ok 17 "000061 to 000063 and 000067 to 000081 up, down and up again as $S, 000072 refused over a held count and a raced one, the write-list functions run as app_writer, and app_job lists every ACTIVE tenant, in $((SECONDS - t17))s"

# 18. Clean up only on success, so a failure leaves the databases to inspect;
# the next run drops them first. DROP ROLE refuses a role that granted a
# membership, as the stand-in did in 000001 and 000061, so DROP OWNED goes
# first.
for db in tyre_provision tyre_demo tyre_trip_migration tyre_standin; do
  super -c "DROP DATABASE $db WITH (FORCE)"
done
super -c "DROP ROLE provision_owner"
super -c "DROP OWNED BY $S" -c "DROP ROLE $S"
echo "provision-tenant: all steps passed"

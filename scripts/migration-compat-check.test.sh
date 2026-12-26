#!/usr/bin/env bash
set -uo pipefail
. "$(dirname "$0")/migration-compat-helpers.sh"

cat >"$work/bin/docker" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$STUB_DIR/docker-calls"
echo "docker $*" >>"$STUB_DIR/calls"
read_or() {
  local file=$1 default=$2
  value=$default
  [ ! -f "$STUB_DIR/$file" ] || read -r value <"$STUB_DIR/$file"
}
counter() {
  local file=$1
  read_or "$file" 0
  n=$((value + 1))
  echo "$n" >"$STUB_DIR/$file"
}
case "$1" in
  build) read_or build-exit 0; exit "$value" ;;
  logs | rm) exit 0 ;;
  inspect)
    read_or api-runs 0; n=$value
    read_or "api-$n.inspect-exit" 0
    [ "$value" -eq 0 ] || exit "$value"
    read_or "api-$n.running" true
    echo "$value"
    exit 0 ;;
  run)
    if [[ " $* " == *" -d "* ]]; then
      echo "$*" >>"$STUB_DIR/api-calls"
      counter api-runs
      rm -f "$STUB_DIR/curl-calls" "$STUB_DIR/readyz.code" "$STUB_DIR/readyz.body"
      for a in "$@"; do
        case "$a" in mc-api:*) sha=${a#mc-api:} ;; esac
      done
      if [ -f "$STUB_DIR/api-$n.code" ]; then
        cp "$STUB_DIR/api-$n.code" "$STUB_DIR/readyz.code"
        [ ! -f "$STUB_DIR/api-$n.body" ] || sed "s/@SHA@/$sha/" "$STUB_DIR/api-$n.body" >"$STUB_DIR/readyz.body"
      else
        echo 200 >"$STUB_DIR/readyz.code"
        printf '{"status":"ready","sha":"%s","revision":"","schemaVersion":9,"schemaDirty":false,"schemaHead":1}' "$sha" >"$STUB_DIR/readyz.body"
      fi
      echo "c$n"
      exit 0
    elif [[ "$*" == *"/migrations:ro"* ]]; then
      for a in "$@"; do
        case "$a" in *:/migrations:ro) folder=${a%:/migrations:ro} ;; esac
      done
      echo "$folder" >>"$STUB_DIR/migrated"
      read_or migrate-fail ""
      if [ -n "$value" ] && [[ "$folder" == *"$value" ]]; then exit 1; fi
      exit 0
    elif [[ " $* " == *" go test "* ]]; then
      counter go-runs
      cat "$STUB_DIR/go-$n.json"
      read_or "go-$n.exit" 0
      exit "$value"
    fi ;;
esac
echo "unexpected docker call: $*" >>"$STUB_DIR/bad-call"
exit 3
EOF
cat >"$work/bin/psql" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$STUB_DIR/psql-calls"
echo "psql $*" >>"$STUB_DIR/calls"
EOF
cat >"$work/bin/python3" <<'EOF'
#!/usr/bin/env bash
echo "$PWD $*" >>"$STUB_DIR/python-calls"
EOF
chmod +x "$work/bin/docker" "$work/bin/psql" "$work/bin/python3"
require_stubs_on_path "$work/bin" docker psql python3

repo="$work/repo"
repo_git() { git -C "$repo" "$@"; }
git init -q -b develop "$repo"
put_file "$repo/db/migrations/000001_a.up.sql" "select 1;"
put_file "$repo/db/seeds/gen_seed_configurations.py" "pass"
put_file "$repo/db/seeds/gen_seed_fixture.py" "pass"
put_file "$repo/api/Dockerfile" "FROM scratch"
repo_git add -A && repo_git commit -q -m c1
c1=$(repo_git rev-parse HEAD)
put_file "$repo/db/migrations/000002_b.up.sql" "select 2;"
repo_git add -A && repo_git commit -q -m c2
c2=$(repo_git rev-parse HEAD)
repo_git checkout -q -b pr
put_file "$repo/db/migrations/000003_c.up.sql" "select 3;"
repo_git add -A && repo_git commit -q -m c3
c3=$(repo_git rev-parse HEAD)
repo_git checkout -q --detach "$c2"
repo_git merge -q --no-ff -m merge pr

event_base="" event_added="" check_out=""
check_reset() {
  rm -rf "$work"/{calls,docker-calls,api-calls,api-runs,go-runs,migrated,psql-calls,python-calls,build-exit,migrate-fail,curl-calls}
  rm -f "$work"/go-* "$work"/api-[0-9]* "$work"/readyz*
  event_base=$c2 event_added=000003
  gh_reset
  gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":21,\"head_sha\":\"$c2\"}]}"
  gh_answer "$(jobs_path 21)" "$(production_jobs success)"
  gh_answer "$staging_runs_path" "{\"workflow_runs\":[{\"id\":31,\"head_sha\":\"$c2\"}]}"
  gh_answer "$(jobs_path 31)" "$(staging_jobs success)"
  gh_answer repos/o/r/pulls/7 '{"body":"Some prose."}'
  { go_event pass p TestA; go_event pass p TestB; go_event pass p; } | tee "$work/go-1.json" "$work/go-2.json" >"$work/go-3.json"
}
serve_in_production() { local sha=$1; gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":21,\"head_sha\":\"$sha\"}]}"; }
serve_on_staging() { local sha=$1; gh_answer "$staging_runs_path" "{\"workflow_runs\":[{\"id\":31,\"head_sha\":\"$sha\"}]}"; }
name_two_release_change() { gh_answer repos/o/r/pulls/7 '{"body":"Two-release change: 000003"}'; }
go_fails() {
  local run=$1 events=$2
  printf '%s' "$events" >"$work/go-$run.json"
  echo 1 >"$work/go-$run.exit"
}
test_b_fails() { local run=$1; go_fails "$run" "$(go_event pass p TestA; go_event fail p TestB; go_event fail p)"; }
never_ready() {
  local run=$1
  printf '{"status":"ready","sha":"@SHA@","revision":"","schemaVersion":83,"schemaDirty":true,"schemaHead":1}' >"$work/api-$run.body"
  echo 200 >"$work/api-$run.code"
}
api_exits() { local run=$1; echo 000 >"$work/api-$run.code"; echo false >"$work/api-$run.running"; }

check_case() {
  local name=$1 want_exit=$2 want_text=$3 got problem="" runner_temp
  rm -f "$work/bad-call"
  runner_temp=$(mktemp -d "$work/rt.XXXXXX")
  check_out=$(cd "$repo" && env REPO=o/r PR_NUMBER=7 BASE_SHA="$event_base" ADDED="$event_added" \
    MIGRATE_IMAGE=migrate/migrate:v0@sha256:0 RUNNER_TEMP="$runner_temp" MC_READY_TIMEOUT=1 \
    bash "$script" check 2>&1)
  got=$?
  if [ -e "$work/bad-call" ]; then
    problem="stub: $(cat "$work/bad-call")"
  elif [ "$got" -ne "$want_exit" ]; then
    problem="exit $got, wanted $want_exit"
  elif [[ "$check_out" != *"$want_text"* ]]; then
    problem="no '$want_text' in the output"
  fi
  report "$name" "$problem" "$check_out"
}
expect() {
  local name=$1 problem=""
  shift
  "$@" || problem="$*"
  report "$name" "$problem" "$check_out"
}
holds_all() {
  local text=$1 want
  shift
  for want in "$@"; do [[ "$text" == *"$want"* ]] || return 1; done
}
out_has() { holds_all "$check_out" "$@"; }
out_lacks() { local text=$1; [[ "$check_out" != *"$text"* ]]; }
calls_have() { local file=$1; shift; holds_all "$(cat "$work/$file")" "$@"; }
go_test_has() { holds_all "$(grep ' go test ' "$work/docker-calls")" "$@"; }
body_read() { grep -qxF repos/o/r/pulls/7 "$work/gh-calls"; }
body_not_read() { ! body_read; }
passes_ran() {
  local want=$1 line ran=""
  while IFS= read -r line; do
    if [[ "$line" == psql\ *"DROP ROLE"* ]]; then ran+="reset "
    elif [[ "$line" == "docker run"*"/migrations:ro"* ]]; then
      case "$line" in
        *"/old-"*) ran+="old " ;;
        *"/base/"*) ran+="base " ;;
        *) ran+="merge " ;;
      esac
    fi
  done <"$work/calls"
  [ "${ran% }" = "$want" ]
}

check_reset
check_case "check: production on the base commit is checked once, and a clean run passes" 0 "(staging and production)"
expect "the one pass is reset, old, merge" passes_ran "reset old merge"
expect "the PR body was not read" body_not_read
expect "the build carries the sha and head" calls_have docker-calls "BUILD_SHA=$c2" "SCHEMA_HEAD=2"
expect "go test runs without vet, with the tags and the skip list" go_test_has -vet=off -count=1 "-tags devheader" -json \
  "TestEveryTYCodeRaisedInSchemaIsRegistered|TestEnumMirrorsMatchTheLiveSchema"
expect "go test gets the three TEST_ URLs" go_test_has \
  "-e TEST_DATABASE_URL=postgres://app_login:ci@localhost:5433/tyre?sslmode=disable" \
  "-e TEST_ADMIN_DATABASE_URL=postgres://postgres:postgres@localhost:5433/tyre?sslmode=disable" \
  "-e TEST_JOB_DATABASE_URL=postgres://app_job:ci@localhost:5433/tyre?sslmode=disable"
expect "the API gets its URL, port and the two placeholders" calls_have api-calls \
  "-e DATABASE_URL=postgres://app_login:ci@localhost:5433/tyre?sslmode=disable" \
  "-e PORT=18080" \
  "-e PHOTO_STORE_URL=https://photos.migration-check.invalid/photos" \
  "-e AZURE_CLIENT_ID=00000000-0000-0000-0000-000000000000"
expect "the old seeds load, configurations and fixture" calls_have psql-calls \
  "old-$c2/db/seeds/002_seed_configurations.sql" "old-$c2/db/seeds/003_seed_fixture.sql"
expect "both generators run in the old seeds folder" calls_have python-calls \
  "old-$c2/db/seeds gen_seed_configurations.py" "old-$c2/db/seeds gen_seed_fixture.py"

check_reset; serve_in_production "$c1"
check_case "check: the base commit's image first, then production's with a baseline pass" 0 "(production)"
expect "the base commit's own label is staging" out_has "(staging)"
expect "order is one pass for the base commit, a baseline and a merge pass for production" passes_ran "reset old merge reset old base reset old merge"
expect "production's image is built from its own head" calls_have docker-calls "BUILD_SHA=$c1" "SCHEMA_HEAD=1"
expect "the PR body was not read" body_not_read

check_reset; serve_in_production "$c1"; serve_on_staging "$c1"
check_case "check: an image that staging and production serve is tested once, and the base commit's after it" 0 "(staging and production)"
expect "the base commit's label says so" out_has "(base commit)"
expect "order is a baseline and a merge pass for the served image, then one pass for the base commit" passes_ran "reset old base reset old merge reset old merge"

check_reset; test_b_fails 1
check_case "check: a test failing on the base commit's image fails the PR" 1 "::error::"
expect "it names the test and the line to add" out_has "p TestB" "Two-release change: 000003"
expect "it does not claim the test passed on a base" out_lacks "passed on the base"
expect "the PR body was read" body_read
check_reset; test_b_fails 1; name_two_release_change
check_case "check: the two-release line turns that failure into a warning" 0 "two-release"
expect "no ::error:: line" out_lacks "::error::"
check_reset; test_b_fails 1; gh_drop repos/o/r/pulls/7
check_case "check: a failed body read is red" 1 "::error::"

check_reset; serve_in_production "$c1"; test_b_fails 2; test_b_fails 3
check_case "check: a failure on both of production's passes is a warning naming the base's migrations" 0 "000002"
expect "a warning names the test" out_has "::warning::" "p TestB"
expect "the PR body was not read" body_not_read
check_reset; serve_in_production "$c1"; test_b_fails 3
check_case "check: a test failing on production's image only on this PR's schema fails the PR" 1 "passed on the base branch's schema"
expect "an error names the test" out_has "::error::" "p TestB"
expect "the PR body was read" body_read
check_reset; serve_in_production "$c1"
go_fails 2 "$(go_event pass r TestZ; go_event fail p)"
go_fails 3 "$(go_event pass r TestZ; go_event fail p TestB; go_event fail p)"
check_case "check: a test in a package that failed bare on the base is a warning" 0 "::warning::"
expect "it does not say the test passed on the base" out_lacks "passed on the base"
expect "no ::error:: line" out_lacks "::error::"
expect "the PR body was not read" body_not_read

check_reset; never_ready 1
check_case "check: the base commit's image not ready on this PR's schema fails the PR" 1 "did not answer ready"
check_reset; name_two_release_change; never_ready 1
check_case "check: not ready, with the two-release line, is a warning" 0 "::warning::"
expect "no ::error:: line" out_lacks "::error::"
check_reset; serve_in_production "$c1"; never_ready 2; never_ready 3
check_case "check: production's image not ready on both of its schemas is a warning" 0 "::warning::"
expect "no ::error:: line" out_lacks "::error::"
expect "the PR body was not read" body_not_read

check_reset; name_two_release_change; api_exits 1
check_case "check: the base commit's image that exits before answering is red, whatever the body says" 1 "exited before answering"
expect "the PR body was not read" body_not_read
expect "no two-release advice" out_lacks "Two-release change: 000003"
check_reset; serve_in_production "$c1"; api_exits 2; api_exits 3
check_case "check: production's image that exits before answering on the baseline is red, not a warning" 1 "exited before answering"
expect "no baseline warning" out_lacks "not this PR's"
expect "the merge pass did not run" passes_ran "reset old merge reset old base"
check_reset; serve_in_production "$c1"; api_exits 3
check_case "check: production's image that exits only on the merge pass is red" 1 "exited before answering"
expect "it names a schema that stops app_login connecting as a cause" out_has "app_login"
check_reset; echo 000 >"$work/api-1.code"; echo 1 >"$work/api-1.inspect-exit"
check_case "check: an API container whose state cannot be read is red" 1 "exited before answering"

check_reset; name_two_release_change; echo "repo/db/migrations" >"$work/migrate-fail"
check_case "check: a migration that fails is red, and no body is read" 1 "::error::"
expect "the PR body was not read" body_not_read
check_reset; name_two_release_change; echo 1 >"$work/build-exit"
check_case "check: a build that fails is red, and no body is read" 1 "::error::"
expect "the PR body was not read" body_not_read
check_reset; name_two_release_change; echo 1 >"$work/go-1.exit"
check_case "check: go test failing with no failing test named is red, and no body is read" 1 "no failing test"
expect "the PR body was not read" body_not_read
check_reset; serve_in_production "$c3"
check_case "check: production's image ahead of the base is red" 1 "update the branch"
check_reset; gh_drop "$(jobs_path 21)"
check_case "check: a failed production lookup is red" 1 "::error::"
check_reset; event_base=$c1
check_case "check: a checkout that is not the merge of the base is red" 1 "::error::"
expect "it names a new push as the remedy" out_has "A new push to the branch starts a new event"
expect "it does not offer a re-run" out_lacks "re-run"
check_reset; event_added='000003;x'
check_case "check: an ADDED that is not numbers is red" 1 "::error::"

no_migrations=$(cd "$repo" && {
  tree=$(printf '100644 blob %s\tDockerfile\n' "$(printf 'FROM scratch\n' | git hash-object -w --stdin)" | git mktree)
  mig=$(printf '100644 blob %s\tnotes.md\n' "$(printf 'notes\n' | git hash-object -w --stdin)" | git mktree)
  dbt=$(printf '040000 tree %s\tmigrations\n' "$mig" | git mktree)
  top=$(printf '040000 tree %s\tapi\n040000 tree %s\tdb\n' "$tree" "$dbt" | git mktree)
  git commit-tree -m no-migrations "$top"
})
check_reset; serve_in_production "$no_migrations"
check_case "check: an old commit whose head cannot be read is red with migration-head's own error" 1 "::error::no NNN_*.up.sql"
check_reset; rm -f "$work/jq-calls"
PATH="$work/jqshim:$PATH" JQ_FAIL_MATCH='Action == "pass"' JQ_FAIL_AFTER=1 \
  check_case "check: a failed second read of the passing tests is red with an error line" 1 "::error::"

finish migration-compat-check

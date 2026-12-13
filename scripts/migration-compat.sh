#!/usr/bin/env bash
# Checks a pull request's migrations against the image that will serve while
# they land (TYRE-508, ADR-0028; spec:
# docs/superpowers/specs/2026-12-13-migration-old-image-check-design.md).
#
# usage: migration-compat.sh SUBCOMMAND ...
#   added BASE_SHA HEAD_SHA   the numbers of the migration files a PR adds
#   old-shas REPO BASE_SHA    the commits whose images serve, one per line
#   ready BASE_URL SHA SECONDS  waits for the old image to answer ready on this schema
#   failures GO_JSON_FILE     the failing tests of a go test -json run
#   escape BODY_FILE NUMBER...  whether the PR body names every NUMBER as a two-release change
#   check                     the whole run, from the environment (REPO, PR_NUMBER, BASE_SHA, ADDED, MIGRATE_IMAGE, RUNNER_TEMP)
# Exit 0 passes, 1 refuses or fails with one ::error:: line, 2 is usage.
# Errors and notices go to stderr, so a caller that captures stdout still shows them.
set -euo pipefail

usage() {
  echo "usage: $0 added BASE_SHA HEAD_SHA | old-shas REPO BASE_SHA | ready BASE_URL SHA SECONDS | failures GO_JSON_FILE | escape BODY_FILE NUMBER... | check" >&2
  exit 2
}

fail() {
  echo "::error::$*" >&2
  exit 1
}

# The commit that merged TYRE-434 (PR #275): the first whose images report the
# schema fields the rollback reading needs (TYRE-508, spec D2). An older
# production image is not checked.
FLOOR=f5c1b9c5f2288d430d735b5d84e37a959673d823

# The deploy job whose success marks the API image production serves: the run
# can fail later, in the web job, with the API already deployed. ci.yml's
# deploy-prod caller job is "Deploy production" and deploy.yml's api job is
# "API to Container Apps"; a test holds both names (TYRE-508, spec D2).
PROD_API_JOB="Deploy production / API to Container Apps"

cmd_added() {
  [ "$#" -eq 2 ] || usage
  local base=$1 head=$2 names
  # --no-renames: git's default detection reads a migration renamed onto a
  # new number as a rename, not an add, and the job would skip (TYRE-508, D1).
  names=$(git diff --name-only --no-renames --diff-filter=A "$base...$head" -- db/migrations) \
    || fail "git could not diff $base...$head, so the migrations the PR adds are unknown"
  # Only a name golang-migrate parses counts: any other file changes nothing an
  # image meets, and the two-release line would have no number to name (D1).
  local re='^db/migrations/([0-9]+)_[^/]+\.(up|down)\.sql$' line out=""
  while IFS= read -r line; do
    line=${line%$'\r'}
    if [[ "$line" =~ $re ]]; then
      out+="${BASH_REMATCH[1]}"$'\n'
    fi
  done <<<"$names"
  printf '%s' "$out" | LC_ALL=C sort -u | paste -sd' ' -
}

# True when REF is ahead of or identical to the floor on the compare API.
past_floor() { # REPO REF
  local status
  status=$(gh api "repos/$1/compare/$FLOOR...$2" --jq .status | tr -d '\r') \
    || fail "cannot compare $2 with TYRE-434's merge commit, so whether it is past the floor is unknown"
  [ "$status" = ahead ] || [ "$status" = identical ]
}

cmd_old_shas() {
  [ "$#" -eq 2 ] || usage
  local repo=$1 base=$2
  [[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || usage
  [[ "$base" =~ ^[0-9a-f]{40}$ ]] || usage

  # Staging's next image is the PR's base commit, with no lookup: the merge's
  # deploy migrates staging while the base commit's image still serves
  # (TYRE-508, spec D2; owner ruling U313).
  local runs id sha jobs prod=""
  runs=$(gh api "repos/$repo/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=100" \
    --jq '.workflow_runs[] | "\(.id) \(.head_sha)"' | tr -d '\r') \
    || fail "cannot read the main runs of ci.yml, so production's image is unknown"
  # Newest first, one page. A rollback dispatch is not followed: the runbook's
  # Roll back leaves production on an older commit than this finds (spec D2).
  while read -r id sha; do
    [ -n "$id" ] || continue
    jobs=$(gh api "repos/$repo/actions/runs/$id/jobs?filter=latest&per_page=100" \
      --jq ".jobs[] | select(.name == \"$PROD_API_JOB\") | .conclusion" | tr -d '\r') \
      || fail "cannot read the jobs of main run $id, so production's image is unknown"
    if [[ $'\n'"$jobs"$'\n' == *$'\nsuccess\n'* ]]; then
      [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || fail "main run $id reports head sha '$sha', which is not a full commit SHA"
      prod=$sha
      break
    fi
  done <<<"$runs"

  local checked=""
  if [ -n "$prod" ]; then
    past_floor "$repo" "$prod" && checked=$prod
  elif past_floor "$repo" main; then
    fail "main is past TYRE-434 but no main run deployed the API to production, so production's image is unknown"
  fi
  if [ -z "$checked" ]; then
    echo "::notice::production predates TYRE-434, so only the base commit's image is checked" >&2
    echo "$base staging"
  elif [ "$checked" = "$base" ]; then
    echo "$base staging and production"
  else
    echo "$base staging"
    echo "$checked production"
  fi
}

# Polls BASE_URL/readyz until it answers HTTP 200 for WANT_SHA with a clean
# schema at or above the image's own head: the rollback-mode verdict of
# deploy-gate.sh, here for an old image on a newer, clean schema (TYRE-508, D4).
wait_ready() { # BASE_URL WANT_SHA TIMEOUT_SECONDS
  local url=$1 want=$2 timeout=$3 poll=${MC_POLL_SECONDS:-2} body deadline
  local code="" got_sha="" sv="" sd="" sh=""
  body=$(mktemp)
  deadline=$((SECONDS + timeout))
  field() { tr -d '\r' <"$body" | sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\([0-9a-z]*\).*/\1/p"; }
  # Ask first and read the deadline after, so an answer on the first try is
  # never timed out.
  while :; do
    # Clear the file so an earlier answer is never read as this one's.
    : >"$body"
    code=$(curl -s --max-time 5 -o "$body" -w '%{http_code}' "$url/readyz") || true
    got_sha=$(tr -d '\r' <"$body" | sed -n 's/.*"sha"[[:space:]]*:[[:space:]]*"\([0-9a-zA-Z]*\)".*/\1/p')
    sv=$(field schemaVersion) sd=$(field schemaDirty) sh=$(field schemaHead)
    if [ "$code" = 200 ] && [ "$got_sha" = "$want" ] && [ "$sd" = false ] \
      && [[ "$sv" =~ ^[0-9]+$ ]] && [[ "$sh" =~ ^[0-9]+$ ]] && [ "$sv" -ge "$sh" ]; then
      rm -f "$body"
      return 0
    fi
    [ "$SECONDS" -lt "$deadline" ] || break
    sleep "$poll"
  done
  rm -f "$body"
  echo "::error::$want did not answer ready within ${timeout}s on this schema (/readyz status=${code:-none} sha=${got_sha:-none} schemaVersion=${sv:-none} schemaDirty=${sd:-none} schemaHead=${sh:-none})" >&2
  return 1
}

cmd_ready() {
  [ "$#" -eq 3 ] || usage
  [[ "$3" =~ ^[0-9]+$ ]] || usage
  wait_ready "$@"
}

# go test -json events of FILE as objects: lines that are not JSON (a build's
# plain-text output) are passed over, and CRs are stripped from both ends.
go_events() { # FILE, then a jq program over the array of events
  local file=$1
  shift
  tr -d '\r' <"$file" | jq -rRs "split(\"\n\") | map(fromjson? | select(type == \"object\")) | $*" | tr -d '\r'
}

# One key per failure: "<package> <test>" for a test or subtest, and the bare
# package for a package that failed with no test failing in it, which is a
# TestMain, setup or build failure and would otherwise vanish (TYRE-508, D5).
failing_tests() { # FILE
  go_events "$1" '
    (map(select(.Action == "fail" and (.Test // "") != "") | .Package) | unique) as $tested
    | ( map(select(.Action == "fail" and (.Test // "") != "") | "\(.Package) \(.Test)")
      + (map(select(.Action == "fail" and (.Test // "") == "") | .Package)
         | map(select(. as $p | $tested | index($p) | not))) )
    | unique | .[]' | LC_ALL=C sort -u
}

passing_tests() { # FILE
  go_events "$1" '
    map(select(.Action == "pass" and (.Test // "") != "") | "\(.Package) \(.Test)") | unique | .[]' | LC_ALL=C sort -u
}

skipped_tests() { # FILE
  go_events "$1" '
    map(select(.Action == "skip" and (.Test // "") != "") | "\(.Package) \(.Test)") | unique | .[]' | LC_ALL=C sort -u
}

cmd_failures() {
  [ "$#" -eq 1 ] || usage
  local file=$1 skipped passed
  [ -f "$file" ] || fail "$file does not exist, so the old image's tests were not read"
  # An integration test skips when its TEST_* URL is unset or misnamed
  # (api/internal/store/store_test.go:31) while the tests that need no database
  # still pass, so a run with every integration test skipped would read green.
  # A check that cannot run fails red (TYRE-508, D5).
  skipped=$(skipped_tests "$file") || fail "cannot read $file as go test -json"
  if [ -n "$skipped" ]; then
    fail "go test skipped $(printf '%s' "$skipped" | paste -sd, -): a skipped integration test means a TEST_* URL did not reach it"
  fi
  passed=$(passing_tests "$file") || fail "cannot read $file as go test -json"
  [ -n "$passed" ] || fail "no test passed in $file, so the old image's tests did not run"
  failing_tests "$file" || fail "cannot read $file as go test -json"
}

# A digit string with its leading zeros gone, so 000082 and 82 compare equal
# as text: arithmetic would wrap a number past 64 bits onto another.
plain_number() { # DIGITS
  local n=$1
  while [[ "$n" == 0?* ]]; do n=${n#0}; done
  printf '%s' "$n"
}

# The numbers named on the "Two-release change:" lines of BODY_FILE. A line
# counts only when it starts with the phrase, so the PR template's own
# Migration line, which quotes it, does not. A line names migrations only
# when nothing but numbers, split by commas or spaces, follows its colon, with
# an optional full stop after the last. Any other line names nothing, not even
# the numbers it starts with, since a number opening the next sentence or
# clause reads as one more on the list (TYRE-508, D6).
named_two_release() { # BODY_FILE NUMBER... ; prints the numbers not named
  local file=$1 line want tok missing="" named=" "
  # Only a space or tab separates: what [[:space:]] takes past ASCII depends
  # on the runner's locale.
  local s=$'[ \t]'
  local list="^$s*[0-9]+(($s*,$s*|$s+)[0-9]+)*\\.?$s*\$"
  local -a toks
  shift
  # A last line with no newline makes read fail but still fills line.
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    # Text set as markdown code is still the text written, and the PR
    # template sets the phrase as code (TYRE-508, D6).
    line=${line//\`/}
    [[ "$line" =~ ^[[:space:]]*Two-release\ change: ]] || continue
    line=${line#*:}
    [[ "$line" =~ $list ]] || continue
    line=${line//,/ }
    read -ra toks <<<"${line//./ }"
    for tok in "${toks[@]}"; do named+="$(plain_number "$tok") "; done
  done <"$file"
  for want in "$@"; do
    [[ "$named" == *" $(plain_number "$want") "* ]] || missing+="${missing:+ }$want"
  done
  [ -z "$missing" ] || { printf '%s\n' "$missing"; return 1; }
}

# The body is only ever read from a file, never interpolated into a command
# (spec anti-goal on PR-supplied text; TYRE-508, D6).
cmd_escape() {
  [ "$#" -ge 2 ] || usage
  [ -f "$1" ] || usage
  local missing
  missing=$(named_two_release "$@") || { echo "not named: $missing"; return 1; }
}

DB_ADMIN=postgres://postgres:postgres@localhost:5433
DB_ORIGIN="postgres://app_login:ci@localhost:5433/tyre?sslmode=disable"

# The tests that fail on any additive migration with the old image running
# fine, by name with the reason: each compares the code's own list with the
# live schema both ways. The PR's own copy runs in the api job against the
# head, so the catalogue stays checked (TYRE-508, D5). A test of the same
# kind that a later PR meets is added here, with its reason, by that PR.
SKIP_TESTS=(
  TestEveryTYCodeRaisedInSchemaIsRegistered # a migration that raises a new TY code
  TestEnumMirrorsMatchTheLiveSchema         # a migration that adds an enum value
)

# The number of each migration up file in DIR above HEAD_NUMBER, as the
# file names write it, comma separated.
migrations_above() { # DIR HEAD_NUMBER
  local f v out=""
  for f in "$1"/*.up.sql; do
    v=${f##*/}
    v=${v%%_*}
    [[ "$v" =~ ^[0-9]+$ ]] || continue
    # 10#: a leading zero would otherwise read as octal.
    if (( 10#$v > $2 )); then out+="$v"$'\n'; fi
  done
  printf '%s' "$out" | LC_ALL=C sort -u | paste -sd, - | sed 's/,/, /g'
}

# One pass: a database migrated as an environment is, then the old image and
# its tests on it. RES is where the answers land (TYRE-508, D3 to D5).
run_pass() { # SHA7 SHA OLD_DIR OLD_HEAD PASS RES
  local sha7=$1 sha=$2 old=$3 old_head=$4 pass=$5 res=$6 started=$SECONDS rc=0 target
  mkdir -p "$res"
  echo "::group::$sha7 $pass pass: database"
  # Roles live in the cluster, not the database: without the drop, a role or
  # grant a migration changed in one pass would carry into the next pass's
  # starting schema, and production's baseline would read this PR's own
  # failure as the base's (D3).
  psql "$DB_ADMIN/postgres" -v ON_ERROR_STOP=1 -q \
    -c "DROP DATABASE IF EXISTS tyre WITH (FORCE)" \
    -c "DO \$\$ DECLARE r record; BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE rolname <> 'postgres' AND rolname NOT LIKE 'pg\\_%' LOOP EXECUTE format('DROP ROLE %I', r.rolname); END LOOP; END \$\$" \
    -c "CREATE DATABASE tyre" \
    || fail "resetting the database failed before the $pass pass for $sha7"
  migrate_up "$old/db/migrations" || fail "the migrations of $sha7 did not apply to an empty database ($pass pass)"
  psql "$DB_ADMIN/tyre" -v ON_ERROR_STOP=1 -q -f "$old/db/seeds/002_seed_configurations.sql" \
    || fail "the configuration seed of $sha7 did not load ($pass pass)"
  psql "$DB_ADMIN/tyre" -v ON_ERROR_STOP=1 -q -f "$old/db/seeds/003_seed_fixture.sql" \
    || fail "the fixture seed of $sha7 did not load ($pass pass)"
  if [ "$pass" = base ]; then target="$WORK/base/db/migrations"; else target="$PWD/db/migrations"; fi
  migrate_up "$target" || fail "the $pass migrations failed on the database seeded from $sha7 (D3: no two-release line excuses a migration that does not apply)"
  psql "$DB_ADMIN/tyre" -v ON_ERROR_STOP=1 -q -c "ALTER ROLE app_login PASSWORD 'ci'" -c "ALTER ROLE app_job PASSWORD 'ci'" \
    || fail "the role passwords could not be set before the $pass pass for $sha7"
  echo "::endgroup::"

  echo "::group::$sha7 $pass pass: /readyz"
  # The two placeholders are what the release build refuses to start without.
  # .invalid never resolves (RFC 2606), so the photo store's startup probe ends
  # in its logged warning and reaches nothing. An older image that needs
  # another variable to start fails here with its own error, and the list
  # grows (TYRE-508, D4).
  docker run -d --name mc-api --network host \
    -e DATABASE_URL="$DB_ORIGIN" -e PORT=18080 \
    -e PHOTO_STORE_URL=https://photos.migration-check.invalid/photos \
    -e AZURE_CLIENT_ID=00000000-0000-0000-0000-000000000000 \
    "mc-api:$sha" >/dev/null || fail "the API image of $sha7 did not start ($pass pass)"
  local msg
  msg=$(wait_ready http://localhost:18080 "$sha" "${MC_READY_TIMEOUT:-60}" 2>&1 >/dev/null) || rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "${msg//::error::/}"
    docker logs --tail 50 mc-api 2>&1 || true
    # The API's start reads the database only to ping it as app_login, so an
    # image that exits before it answers failed on the job's own setup,
    # unless the PR's migrations change that role's right to connect. Either
    # way it is red, and neither a baseline nor a two-release line excuses it
    # (TYRE-508, D4, D6).
    if [ "$(docker inspect -f '{{.State.Running}}' mc-api 2>/dev/null | tr -d '\r')" != true ]; then
      echo "::endgroup::"
      fail "the API image of $sha7 exited before answering ready ($pass pass), so its readiness on this schema is unknown: a start variable the placeholders lack, or a migration that stops app_login connecting? Its log is in the /readyz group above"
    fi
    echo 1 >"$res/ready"
  else
    echo 0 >"$res/ready"
  fi
  docker rm -f mc-api >/dev/null 2>&1 || true
  echo "::endgroup::"

  echo "::group::$sha7 $pass pass: go test"
  local skip
  skip="^($(IFS='|'; echo "${SKIP_TESTS[*]}"))\$"
  rc=0
  docker run --rm --network host \
    -e TEST_DATABASE_URL="$DB_ORIGIN" \
    -e TEST_ADMIN_DATABASE_URL="$DB_ADMIN/tyre?sslmode=disable" \
    -e TEST_JOB_DATABASE_URL="postgres://app_job:ci@localhost:5433/tyre?sslmode=disable" \
    "mc-build:$sha" go test -count=1 -tags devheader -vet=off -json -skip "$skip" ./... \
    >"$res/go.json" 2>"$res/go.stderr" || rc=$?
  echo "$rc" >"$res/go.exit"
  echo "::endgroup::"
  # failing_tests refuses a skipped test, a run with no passing test and an
  # unreadable file, each red with its own ::error:: line (D5).
  cmd_failures "$res/go.json" >"$res/go.fail" || exit 1
  passing_tests "$res/go.json" >"$res/go.pass" || fail "cannot read the go test -json of $sha7 ($pass pass)"
  if [ "$rc" -ne 0 ] && [ ! -s "$res/go.fail" ]; then
    tail -n 20 "$res/go.stderr" >&2 || true
    fail "go test failed with no failing test named for $sha7 ($pass pass), exit $rc"
  fi
  if [ "$pass" = base ]; then
    migrations_above "$WORK/base/db/migrations" "$old_head" >"$res/above" \
      || fail "cannot list the base's migrations above $old_head"
  fi
  echo "timing: $pass pass for $sha7 in $((SECONDS - started))s"
}

# migration-head.sh writes its ::error:: on stdout, where a caller that
# captures the head would drop it, so a failure's output goes to stderr.
migration_head() { # DIR
  local out
  if out=$(bash "$here/migration-head.sh" "$1"); then
    printf '%s\n' "$out"
  else
    printf '%s\n' "${out:-::error::migration-head.sh could not read $1}" >&2
    return 1
  fi
}

migrate_up() { # DIR
  docker run --rm --network host -v "$1:/migrations:ro" "$MIGRATE_IMAGE" \
    -path=/migrations -database "$DB_ADMIN/tyre?sslmode=disable" up
}

# Prints "fail<TAB>message" and "warn<TAB>message" for one old sha's results.
# D4: not ready on this PR's schema fails the PR unless the base's schema fails
# it too. D5: a test failing on this PR's schema fails the PR unless it, or
# its whole package, failed on the base's (TYRE-508, D6, lead's call 9).
judge() { # SHA_DIR
  local dir=$1 sha7 label old_head above="" have_base=0 key pkg base_note
  IFS='|' read -r sha7 label old_head <"$dir/meta"
  [ -d "$dir/base" ] && have_base=1
  [ "$have_base" -eq 0 ] || above=$(cat "$dir/base/above")
  base_note="the base's migrations above $old_head: $above"

  if [ "$(cat "$dir/merge/ready")" = 1 ]; then
    if [ "$have_base" -eq 1 ] && [ "$(cat "$dir/base/ready")" = 1 ]; then
      printf 'warn\t%s (%s) did not answer ready on this PR'\''s schema, nor on the base branch'\''s, so it is not this PR'\''s; %s\n' "$sha7" "$label" "$base_note"
    else
      printf 'fail\t%s (%s) did not answer ready on this PR'\''s schema\n' "$sha7" "$label"
    fi
  fi
  while IFS= read -r key; do
    [ -n "$key" ] || continue
    pkg=${key%% *}
    if [ "$have_base" -eq 1 ] && { grep -qFx -- "$key" "$dir/base/go.fail" || grep -qFx -- "$pkg" "$dir/base/go.fail"; }; then
      printf 'warn\t%s (%s) %s fails on the base branch'\''s schema too, so it is not this PR'\''s; %s\n' "$sha7" "$label" "$key" "$base_note"
    elif [ "$have_base" -eq 1 ] && grep -qFx -- "$key" "$dir/base/go.pass"; then
      printf 'fail\t%s (%s) fails %s on this PR'\''s schema, and passed on the base branch'\''s schema\n' "$sha7" "$label" "$key"
    else
      printf 'fail\t%s (%s) fails %s on this PR'\''s schema\n' "$sha7" "$label" "$key"
    fi
  done <"$dir/merge/go.fail"
}

cmd_check() {
  [ "$#" -eq 0 ] || usage
  local v
  for v in REPO PR_NUMBER BASE_SHA ADDED MIGRATE_IMAGE RUNNER_TEMP; do
    [ -n "${!v:-}" ] || fail "$v is not set, so the migration check cannot run"
  done
  [[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "REPO '$REPO' is not owner/name"
  [[ "$PR_NUMBER" =~ ^[0-9]+$ ]] || fail "PR_NUMBER '$PR_NUMBER' is not a number"
  [[ "$BASE_SHA" =~ ^[0-9a-f]{40}$ ]] || fail "BASE_SHA '$BASE_SHA' is not a full commit SHA"
  [[ "$ADDED" =~ ^[0-9]+( [0-9]+)*$ ]] || fail "ADDED '$ADDED' is not a list of migration numbers"
  # Both the base commit's image and the baseline rest on the checkout being
  # the merge of exactly this base (TYRE-508, spec D3).
  [ "$(git rev-parse HEAD^1 2>/dev/null)" = "$BASE_SHA" ] && git rev-parse -q --verify HEAD^2 >/dev/null \
    || fail "the checkout is not a merge of $BASE_SHA, so the migrations on this PR's schema are unknown: the event's merge commit was not made on its own base sha. A new push to the branch, or Update branch, starts a new event that clears it"
  WORK=$RUNNER_TEMP/migration-compat
  local here
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  mkdir -p "$WORK/base" "$WORK/results"
  trap 'docker rm -f mc-api >/dev/null 2>&1 || true' EXIT

  local shas sha label old old_head base_head sha7 started pass res
  shas=$(cmd_old_shas "$REPO" "$BASE_SHA") || exit 1
  git archive "$BASE_SHA" db/migrations | tar -x -C "$WORK/base" || fail "cannot read the migrations of $BASE_SHA"
  base_head=$(migration_head "$WORK/base/db/migrations") || exit 1

  local fails_found=() warns_found=() line
  while read -r sha label; do
    [ -n "$sha" ] || continue
    sha7=${sha:0:7}
    echo "checking $sha7 ($label)"
    old=$WORK/old-$sha
    mkdir -p "$old"
    git archive "$sha" api db | tar -x -C "$old" || fail "cannot read $sha, so its image cannot be built"
    old_head=$(migration_head "$old/db/migrations") || exit 1
    if [ "$old_head" -gt "$base_head" ]; then
      fail "$sha7 ($label) has migrations up to $old_head, above the base's $base_head: update the branch onto develop, since the merge ref lacks a migration the database already has"
    fi

    echo "::group::$sha7 builds"
    started=$SECONDS
    # The image and its tests are built from the old commit's own Dockerfile,
    # as its deploy builds them (TYRE-508, lead's call 2).
    docker build -q --target build --build-arg "BUILD_SHA=$sha" --build-arg "SCHEMA_HEAD=$old_head" -t "mc-build:$sha" "$old/api" >/dev/null \
      || fail "the build stage of $sha7 did not build"
    docker build -q --build-arg "BUILD_SHA=$sha" --build-arg "SCHEMA_HEAD=$old_head" -t "mc-api:$sha" "$old/api" >/dev/null \
      || fail "the API image of $sha7 did not build"
    echo "timing: built $sha7 in $((SECONDS - started))s"
    (cd "$old/db/seeds" && python3 gen_seed_configurations.py && python3 gen_seed_fixture.py) \
      || fail "the seeds of $sha7 did not generate"
    echo "::endgroup::"

    # A baseline pass runs first when the base holds migrations the image has
    # not met: only production's image can lack them, since the base commit's
    # head is the base's. Their breaks are the base's, not this PR's (D3).
    local passes=(merge)
    if [ "$label" = production ] && [ "$base_head" -gt "$old_head" ]; then passes=(base merge); fi
    res=$WORK/results/$sha
    mkdir -p "$res"
    printf '%s|%s|%s\n' "$sha7" "$label" "$old_head" >"$res/meta"
    for pass in "${passes[@]}"; do
      run_pass "$sha7" "$sha" "$old" "$old_head" "$pass" "$res/$pass"
    done
    # A process substitution's exit status is never read, so a judge that
    # failed partway would leave its verdict short and the job could pass.
    judge "$res" >"$res/verdict" || fail "cannot judge the results of $sha7 ($label)"
    while IFS=$'\t' read -r kind line; do
      [ -n "$kind" ] || continue
      if [ "$kind" = fail ]; then fails_found+=("$line"); else warns_found+=("$line"); fi
    done <"$res/verdict"
  done <<<"$shas"

  local w
  for w in ${warns_found[@]+"${warns_found[@]}"}; do echo "::warning::$w"; done
  [ "${#fails_found[@]}" -gt 0 ] || return 0

  gh api "repos/$REPO/pulls/$PR_NUMBER" --jq '.body // ""' >"$WORK/body" \
    || fail "cannot read the body of pull request $PR_NUMBER, so a two-release line cannot be looked for"
  local f
  # A migration or job failure never reaches here: only the readiness and test
  # verdicts can be excused by a two-release line (D6).
  if named_two_release "$WORK/body" $ADDED >/dev/null; then
    for f in "${fails_found[@]}"; do echo "::warning::$f: named a two-release change in this PR's body"; done
    return 0
  fi
  for f in "${fails_found[@]}"; do echo "::error::$f"; done
  echo "::error::a change the serving image cannot survive ships in two releases: add the line 'Two-release change: ${ADDED// /, }' to the PR body and re-run the job, which reads the edited body (docs/runbooks/environment-release.md, What this order rests on)"
  return 1
}

[ "$#" -ge 1 ] || usage
sub=$1
shift
case "$sub" in
  added) cmd_added "$@" ;;
  old-shas) cmd_old_shas "$@" ;;
  ready) cmd_ready "$@" ;;
  failures) cmd_failures "$@" ;;
  escape) cmd_escape "$@" ;;
  check) cmd_check "$@" ;;
  *) usage ;;
esac

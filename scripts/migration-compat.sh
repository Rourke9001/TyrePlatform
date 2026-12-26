#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: $0 added BASE_SHA HEAD_SHA | pull-request | push BRANCH BEFORE_SHA | old-shas REPO BASE_SHA | ready BASE_URL SHA SECONDS | failures GO_JSON_FILE | escape BODY_FILE NUMBER... | check" >&2
  exit 2
}

fail() {
  echo "::error::$*" >&2
  exit 1
}

FLOOR=f5c1b9c5f2288d430d735b5d84e37a959673d823

PROD_API_JOB="Deploy production / API to Container Apps"
declare -A API_JOB=([develop]="Deploy staging / API to Container Apps" [main]=$PROD_API_JOB)

cmd_added() {
  [ "$#" -eq 2 ] || usage
  local base=$1 head=$2 names
  names=$(git diff --name-only --no-renames --diff-filter=A "$base...$head" -- db/migrations) \
    || fail "git could not diff $base...$head, so the migrations the PR adds are unknown"
  local re='^db/migrations/([0-9]+)_[^/]+\.up\.sql$' line out=""
  while IFS= read -r line; do
    line=${line%$'\r'}
    if [[ "$line" =~ $re ]]; then
      out+="${BASH_REMATCH[1]}"$'\n'
    fi
  done <<<"$names"
  printf '%s' "$out" | LC_ALL=C sort -u | paste -sd' ' -
}

read_migrations() {
  local -n into=$2
  local listing meta path re='^db/migrations/[0-9]+_[^/]+\.up\.sql$'
  listing=$(git -c core.quotePath=false ls-tree -r "$1" -- db/migrations) \
    || fail "git could not read the migrations of $1, so nothing can be compared with them"
  into=()
  while IFS=$'\t' read -r meta path; do
    if [[ "$path" =~ $re ]]; then into[$path]=${meta##* }; fi
  done <<<"$listing"
  [ "${#into[@]}" -gt 0 ] || fail "$1 holds no up migration, so nothing can be compared with it"
}

read_number() {
  number=${1##*/}
  number=$((10#${number%%_*}))
}

# Prints each migration of commit $2 that a database migrated at commit $1
# would never run, and the number that database is at.
passed_over() {
  local -A old=() new=()
  local path number head=-1
  read_migrations "$1" old
  read_migrations "$2" new
  for path in "${!old[@]}"; do
    [ -n "${new[$path]:-}" ] || continue
    read_number "$path"
    if [ "$number" -gt "$head" ]; then head=$number; fi
  done
  for path in "${!new[@]}"; do
    [ -z "${old[$path]:-}" ] || continue
    read_number "$path"
    if [ "$number" -le "$head" ]; then echo "$path $head"; fi
  done
}

require_repo() {
  [[ "${REPO:-}" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "REPO '${REPO:-}' is not owner/name"
}

# Reads the pushes to branch $1 up to commit $2, newest first, and into ran the
# migrations of the newest one whose deploy migrated, which that database has run.
read_pushes() {
  local job=${API_JOB[$1]:-} runs sha id steps path
  [ -n "$job" ] || fail "no deploy follows a push to $1, so what its database has run is unknown"
  runs=$(gh api "repos/$REPO/actions/workflows/ci.yml/runs?branch=$1&event=push&per_page=100" \
    --jq '.workflow_runs[] | "\(.head_sha) \(.id)"' | tr -d '\r') \
    || fail "cannot read the push runs of $1, so what its database has run is unknown"
  pushes=() ran=() ran_at="" ran_head=-1
  while read -r sha id; do
    [ -n "$sha" ] && git merge-base --is-ancestor "$sha" "$2" 2>/dev/null || continue
    pushes+=("$sha")
    [ -z "$ran_at" ] || continue
    steps=$(gh api "repos/$REPO/actions/runs/$id/jobs?filter=all&per_page=100" \
      --jq ".jobs[] | select(.name == \"$job\") | .steps[] | select(.name == \"Migrate\") | .conclusion" | tr -d '\r') \
      || fail "cannot read the jobs of push run $id, so what the database of $1 has run is unknown"
    if [[ $'\n'"$steps"$'\n' == *$'\nsuccess\n'* ]]; then ran_at=$sha; fi
  done <<<"$runs"
  [ -n "$ran_at" ] || return 0
  read_migrations "$ran_at" ran
  for path in "${!ran[@]}"; do
    read_number "$path"
    if [ "$number" -gt "$ran_head" ]; then ran_head=$number; fi
  done
}

may_be_repaired() {
  read_number "$1"
  [ -n "$ran_at" ] && [ "$number" -gt "$ran_head" ]
}

# Whether the pull request that last touched $1, up to commit $2, repaired a
# failed migration of that number.
was_repaired() {
  local sha body status=0
  may_be_repaired "$1" || return 1
  sha=$(git log -1 --first-parent --format=%H "$2" -- "$1") || fail "git cannot find the commit that last touched $1"
  body=$(mktemp)
  gh api "repos/$REPO/commits/$sha/pulls" \
    --jq '.[] | select(.merged_at != null and .base.ref == "develop") | .body // ""' >"$body" \
    || fail "cannot read the pull request of $sha, so a failed-migration line cannot be looked for"
  named_in_body "Failed migration" "$body" "$number" >/dev/null || status=1
  rm -f "$body"
  return "$status"
}

# Prints each migration of commit $1 that a database at one of the pushes
# before it, or at one of the other commits given, would never run.
passed_over_since() {
  local commit=$1 sha found="" path head
  local -A held=()
  shift
  for sha in "$@" ${pushes[@]+"${pushes[@]}"}; do
    [ "$sha" != "$commit" ] && git merge-base --is-ancestor "$sha" "$commit" 2>/dev/null || continue
    found+=$(passed_over "$sha" "$commit")$'\n' || exit 1
  done
  found=$(LC_ALL=C sort -k1,1 -k2,2nr <<<"$found" | awk 'NF && !seen[$1]++')
  read_migrations "$commit" held
  while read -r path head; do
    [ -n "$path" ] || continue
    [ "${ran[$path]:-}" != "${held[$path]}" ] || continue
    was_repaired "$path" "$commit" || echo "$path $head"
  done <<<"$found"
}

cmd_push() {
  [ "$#" -eq 2 ] || usage
  require_repo
  local branch=$1 before=$2 commit late old_late path head sha bad=0
  local -A now=() old=() said=()
  local -A ran=()
  local pushes ran_at ran_head
  git merge-base --is-ancestor "$before" HEAD 2>/dev/null \
    || fail "$before, the commit before this push, is not in this checkout's history, so the push cannot be checked"
  commit=$(git rev-parse HEAD)
  read_pushes "$branch" "$commit"
  read_migrations "$commit" now

  for path in "${!ran[@]}"; do
    [ "${now[$path]:-}" != "${ran[$path]}" ] || continue
    echo "::error::$path changed after it merged, and the database of $branch has run it as it was at $ran_at. A new pull request puts it back, and makes the change in a new migration" >&2
    bad=1
  done

  for sha in "$before" ${pushes[@]+"${pushes[@]}"}; do
    if [ -n "$ran_at" ] && git merge-base --is-ancestor "$sha" "$ran_at"; then continue; fi
    read_migrations "$sha" old
    old_late=""
    for path in "${!old[@]}"; do
      if [ "${now[$path]:-}" = "${old[$path]}" ] || [ -n "${ran[$path]:-}${said[$path]:-}" ]; then continue; fi
      if [ -z "${now[$path]:-}" ]; then
        read_number "$path"
        [ "$number" -gt "$ran_head" ] || continue
        [ -n "$old_late" ] || old_late=$(passed_over_since "$sha" "$before") || exit 1
        [[ $'\n'"$old_late" != *$'\n'"$path "* ]] || continue
      fi
      said[$path]=1
      was_repaired "$path" "$commit" && continue
      echo "::error::$path changed after it merged, so a database may hold what it was at $sha. If it failed on $branch, a new pull request puts it right, with the line 'Failed migration: <its number>' in its body (docs/runbooks/environment-release.md, When a migrate fails)" >&2
      bad=1
    done
  done

  late=$(passed_over_since "$commit" "$before") || exit 1
  while read -r path head; do
    [ -n "$path" ] || continue
    echo "::error::$path merged after $head, so a database that is at $head never runs it. A new pull request gives it the next free number: it may rename this file, which no deploy has run" >&2
    bad=1
  done <<<"$late"
  [ "$bad" -eq 0 ] || return 1
  echo "no merged migration changed, and every new one comes after those that $branch already had"
}

cmd_pull_request() {
  [ "$#" -eq 0 ] || usage
  require_repo
  [[ "${PR_NUMBER:-}" =~ ^[0-9]+$ ]] || fail "PR_NUMBER '${PR_NUMBER:-}' is not a number"
  local base path number head late="" body="" added bad=0
  local -A merged=() here=() ran=() failed=()
  local touched=() pushes ran_at ran_head
  base=$(git merge-base origin/develop HEAD) \
    || fail "git cannot find where this branch left origin/develop, so its migrations cannot be compared"
  read_migrations "$base" merged
  read_migrations HEAD here
  for path in "${!merged[@]}"; do
    if [ "${here[$path]:-}" != "${merged[$path]}" ]; then touched+=("$path"); fi
  done
  added=$(passed_over "$base" HEAD) || exit 1

  if [ "${#touched[@]}" -gt 0 ] || [ -n "$added" ]; then read_pushes develop "$base"; fi
  if [ "${#touched[@]}" -gt 0 ]; then
    late=$(passed_over_since "$base") || exit 1
    body=$(mktemp)
    gh api "repos/$REPO/pulls/$PR_NUMBER" --jq '.body // ""' >"$body" \
      || fail "cannot read the body of pull request $PR_NUMBER, so a failed-migration line cannot be looked for"
  fi
  for path in ${touched[@]+"${touched[@]}"}; do
    read_number "$path"
    if [ -n "${ran[$path]:-}" ]; then
      if [ "${here[$path]:-}" = "${ran[$path]}" ]; then
        echo "::notice::$path goes back to what staging ran"
        continue
      fi
      echo "::error::$path is already on develop, and staging has run it. Put it back and write a new migration" >&2
      bad=1
    elif [ -z "${here[$path]:-}" ] && { [ "$number" -le "$ran_head" ] || [[ $'\n'"$late" == *$'\n'"$path "* ]]; }; then
      echo "::notice::$path merged below a higher number, so no deploy has run it and it may go"
    elif may_be_repaired "$path" && named_in_body "Failed migration" "$body" "$number" >/dev/null; then
      echo "::notice::$path failed on staging, as this pull request's body says, so it may be put right"
      if [ -z "${here[$path]:-}" ]; then failed[$number]=1; fi
    else
      echo "::error::$path is already on develop, so a database may have run it. Put it back and write a new migration. If it failed on staging, it may change once the body has the line 'Failed migration: $number' (docs/runbooks/environment-release.md, When a migrate fails)" >&2
      bad=1
    fi
  done
  [ -z "$body" ] || rm -f "$body"

  while read -r path head; do
    [ -n "$path" ] || continue
    read_number "$path"
    [ -z "${failed[$number]:-}" ] || continue
    [ "${ran[$path]:-}" != "${here[$path]}" ] || continue
    echo "::error::$path is numbered at or below $head, the highest migration on develop, so staging would never run it. Give it the next free number" >&2
    bad=1
  done <<<"$added"
  [ "$bad" -eq 0 ] || return 1
  echo "no merged migration changes, and each new one is numbered above develop's"
}

past_floor() {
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

  # A merge migrates staging while the base commit's image still serves, so the
  # base commit is staging's old image.
  local runs id sha jobs prod=""
  runs=$(gh api "repos/$repo/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=100" \
    --jq '.workflow_runs[] | "\(.id) \(.head_sha)"' | tr -d '\r') \
    || fail "cannot read the main runs of ci.yml, so production's image is unknown"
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

wait_ready() {
  local url=$1 want=$2 timeout=$3 poll=${MC_POLL_SECONDS:-2} body deadline
  local code="" got_sha="" sv="" sd="" sh=""
  body=$(mktemp)
  deadline=$((SECONDS + timeout))
  field() { tr -d '\r' <"$body" | sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\([0-9a-z]*\).*/\1/p"; }
  while :; do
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

go_events() {
  local file=$1
  shift
  tr -d '\r' <"$file" | jq -rRs "split(\"\n\") | map(fromjson? | select(type == \"object\")) | $*" | tr -d '\r'
}

failing_tests() {
  go_events "$1" '
    (map(select(.Action == "fail" and (.Test // "") != "") | .Package) | unique) as $tested
    | ( map(select(.Action == "fail" and (.Test // "") != "") | "\(.Package) \(.Test)")
      + (map(select(.Action == "fail" and (.Test // "") == "") | .Package)
         | map(select(. as $p | $tested | index($p) | not))) )
    | unique | .[]' | LC_ALL=C sort -u
}

passing_tests() {
  go_events "$1" '
    map(select(.Action == "pass" and (.Test // "") != "") | "\(.Package) \(.Test)") | unique | .[]' | LC_ALL=C sort -u
}

skipped_tests() {
  go_events "$1" '
    map(select(.Action == "skip" and (.Test // "") != "") | "\(.Package) \(.Test)") | unique | .[]' | LC_ALL=C sort -u
}

cmd_failures() {
  [ "$#" -eq 1 ] || usage
  local file=$1 skipped passed
  [ -f "$file" ] || fail "$file does not exist, so the old image's tests were not read"
  skipped=$(skipped_tests "$file") || fail "cannot read $file as go test -json"
  if [ -n "$skipped" ]; then
    fail "go test skipped $(printf '%s' "$skipped" | paste -sd, -): a skipped integration test means a TEST_* URL did not reach it"
  fi
  passed=$(passing_tests "$file") || fail "cannot read $file as go test -json"
  [ -n "$passed" ] || fail "no test passed in $file, so the old image's tests did not run"
  failing_tests "$file" || fail "cannot read $file as go test -json"
}

plain_number() {
  local n=$1
  while [[ "$n" == 0?* ]]; do n=${n#0}; done
  printf '%s' "$n"
}

named_in_body() {
  local label=$1 file=$2 line want tok missing="" named=" "
  local s=$'[ \t]'
  local list="^$s*[0-9]+(($s*,$s*|$s+)[0-9]+)*\\.?$s*\$"
  local -a toks
  shift 2
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line%$'\r'}
    line=${line//\`/}
    [[ "$line" =~ ^[[:space:]]*"$label": ]] || continue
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

cmd_escape() {
  [ "$#" -ge 2 ] || usage
  [ -f "$1" ] || usage
  local missing
  missing=$(named_in_body "Two-release change" "$@") || { echo "not named: $missing"; return 1; }
}

DB_ADMIN=postgres://postgres:postgres@localhost:5433
DB_ORIGIN="postgres://app_login:ci@localhost:5433/tyre?sslmode=disable"

SKIP_TESTS=(
  TestEveryTYCodeRaisedInSchemaIsRegistered
  TestEnumMirrorsMatchTheLiveSchema
)

migrations_above() {
  local f v out=""
  for f in "$1"/*.up.sql; do
    v=${f##*/}
    v=${v%%_*}
    [[ "$v" =~ ^[0-9]+$ ]] || continue
    if (( 10#$v > $2 )); then out+="$v"$'\n'; fi
  done
  printf '%s' "$out" | LC_ALL=C sort -u | paste -sd, - | sed 's/,/, /g'
}

run_pass() {
  local sha7=$1 sha=$2 old=$3 old_head=$4 pass=$5 res=$6 started=$SECONDS rc=0 target
  mkdir -p "$res"
  echo "::group::$sha7 $pass pass: database"
  # Roles belong to the cluster, not the database, so dropping the database
  # leaves them for the next pass.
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

migration_head() {
  local out
  if out=$(bash "$here/migration-head.sh" "$1"); then
    printf '%s\n' "$out"
  else
    printf '%s\n' "${out:-::error::migration-head.sh could not read $1}" >&2
    return 1
  fi
}

migrate_up() {
  docker run --rm --network host -v "$1:/migrations:ro" "$MIGRATE_IMAGE" \
    -path=/migrations -database "$DB_ADMIN/tyre?sslmode=disable" up
}

judge() {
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
  [ "$(git rev-parse HEAD^1 2>/dev/null)" = "$BASE_SHA" ] && git rev-parse -q --verify HEAD^2 >/dev/null \
    || fail "the checkout is not a merge of $BASE_SHA, so the migrations on this PR's schema are unknown: the event's merge commit was not made on its own base sha. A new push to the branch starts a new event that clears it"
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
    docker build -q --target build --build-arg "BUILD_SHA=$sha" --build-arg "SCHEMA_HEAD=$old_head" -t "mc-build:$sha" "$old/api" >/dev/null \
      || fail "the build stage of $sha7 did not build"
    docker build -q --build-arg "BUILD_SHA=$sha" --build-arg "SCHEMA_HEAD=$old_head" -t "mc-api:$sha" "$old/api" >/dev/null \
      || fail "the API image of $sha7 did not build"
    echo "timing: built $sha7 in $((SECONDS - started))s"
    (cd "$old/db/seeds" && python3 gen_seed_configurations.py && python3 gen_seed_fixture.py) \
      || fail "the seeds of $sha7 did not generate"
    echo "::endgroup::"

    local passes=(merge)
    if [ "$label" = production ] && [ "$base_head" -gt "$old_head" ]; then passes=(base merge); fi
    res=$WORK/results/$sha
    mkdir -p "$res"
    printf '%s|%s|%s\n' "$sha7" "$label" "$old_head" >"$res/meta"
    for pass in "${passes[@]}"; do
      run_pass "$sha7" "$sha" "$old" "$old_head" "$pass" "$res/$pass"
    done
    # Bash ignores the exit status of a process substitution, so the verdict
    # goes through a file.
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
  if named_in_body "Two-release change" "$WORK/body" $ADDED >/dev/null; then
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
  pull-request) cmd_pull_request "$@" ;;
  push) cmd_push "$@" ;;
  old-shas) cmd_old_shas "$@" ;;
  ready) cmd_ready "$@" ;;
  failures) cmd_failures "$@" ;;
  escape) cmd_escape "$@" ;;
  check) cmd_check "$@" ;;
  *) usage ;;
esac

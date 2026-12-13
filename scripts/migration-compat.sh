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
# Exit 0 passes, 1 refuses or fails with one ::error:: line, 2 is usage.
# Errors and notices go to stderr, so a caller that captures stdout still shows them.
set -euo pipefail

usage() {
  echo "usage: $0 added BASE_SHA HEAD_SHA | old-shas REPO BASE_SHA | ready BASE_URL SHA SECONDS | failures GO_JSON_FILE | escape BODY_FILE NUMBER..." >&2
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

# True when the compare API calls TO ahead of or identical to the floor.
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
  failing_tests "$file"
}

# The numbers named on the "Two-release change:" lines of BODY_FILE, as plain
# numbers, one per line. A line counts only when it starts with the phrase, so
# the PR template's own Migration line, which quotes it, does not (TYRE-508, D6).
named_two_release() { # BODY_FILE NUMBER... ; prints the numbers not named
  local file=$1 line n want missing="" named=" "
  shift
  while IFS= read -r line; do
    line=${line%$'\r'}
    [[ "$line" =~ ^[[:space:]]*Two-release\ change: ]] || continue
    line=${line#*:}
    while [[ "$line" =~ ([0-9]+) ]]; do
      named+="$((10#${BASH_REMATCH[1]})) "
      line=${line#*"${BASH_REMATCH[1]}"}
    done
  done <"$file"
  for want in "$@"; do
    [[ "$named" == *" $((10#$want)) "* ]] || missing+="${missing:+ }$want"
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

[ "$#" -ge 1 ] || usage
sub=$1
shift
case "$sub" in
  added) cmd_added "$@" ;;
  old-shas) cmd_old_shas "$@" ;;
  ready) cmd_ready "$@" ;;
  failures) cmd_failures "$@" ;;
  escape) cmd_escape "$@" ;;
  *) usage ;;
esac

#!/usr/bin/env bash
# Checks a pull request's migrations against the image that will serve while
# they land (TYRE-508, ADR-0028; spec:
# docs/superpowers/specs/2026-12-13-migration-old-image-check-design.md).
#
# usage: migration-compat.sh SUBCOMMAND ...
#   added BASE_SHA HEAD_SHA   the numbers of the migration files a PR adds
#   old-shas REPO BASE_SHA    the commits whose images serve, one per line
# Exit 0 passes, 1 refuses or fails with one ::error:: line, 2 is usage.
# Errors and notices go to stderr, so a caller that captures stdout still shows them.
set -euo pipefail

usage() {
  echo "usage: $0 added BASE_SHA HEAD_SHA | old-shas REPO BASE_SHA" >&2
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

[ "$#" -ge 1 ] || usage
sub=$1
shift
case "$sub" in
  added) cmd_added "$@" ;;
  old-shas) cmd_old_shas "$@" ;;
  *) usage ;;
esac

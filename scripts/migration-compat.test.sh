#!/usr/bin/env bash
set -uo pipefail
. "$(dirname "$0")/migration-compat-helpers.sh"

run_case() {
  local name=$1 want_exit=$2 want_out=$3 want_text=$4 out err got problem=""
  shift 4
  rm -f "$work/bad-call"
  out=$("$@" 2>"$work/stderr")
  got=$?
  err=$(cat "$work/stderr")
  if [ -e "$work/bad-call" ]; then
    problem="stub: $(cat "$work/bad-call")"
  elif [ "$got" -ne "$want_exit" ]; then
    problem="exit $got, wanted $want_exit"
  elif [ "$want_out" != "*" ] && [ "$out" != "$want_out" ]; then
    problem="stdout '$out', wanted '$want_out'"
  elif [ -n "$want_text" ] && [[ "$out"$'\n'"$err" != *"$want_text"* ]]; then
    problem="no '$want_text' in the output"
  fi
  report "$name" "$problem" "$out"$'\n'"$err"
}

in_repo() {
  local dir=$1
  shift
  (cd "$dir" && bash "$script" "$@")
}

added_repo="$work/added"
added_git() { git -C "$added_repo" "$@"; }
git init -q -b develop "$added_repo"
put_file "$added_repo/db/migrations/000001_a.up.sql" "select 1;"
added_git add -A && added_git commit -q -m c1
first=$(added_git rev-parse HEAD)
added_git branch topic
put_file "$added_repo/db/migrations/000002_b.up.sql" "select 2;"
added_git add -A && added_git commit -q -m base
base=$(added_git rev-parse HEAD)
added_git checkout -q topic
put_file "$added_repo/db/migrations/000003_c.up.sql" "select 3;"
put_file "$added_repo/db/migrations/000001_a.up.sql" "select 11;"
put_file "$added_repo/db/migrations/notes.md" "notes"
put_file "$added_repo/api/x.go" "package x"
added_git add -A && added_git commit -q -m topic
head=$(added_git rev-parse HEAD)

added_git checkout -q -b two "$first"
put_file "$added_repo/db/migrations/000004_d.up.sql" "select 4;"
added_git add -A && added_git commit -q -m d
put_file "$added_repo/db/migrations/000003_c.up.sql" "select 3;"
added_git add -A && added_git commit -q -m c
two=$(added_git rev-parse HEAD)

added_git checkout -q -b renamed "$first"
added_git mv db/migrations/000001_a.up.sql db/migrations/000005_a.up.sql
added_git commit -q -m renamed
renamed=$(added_git rev-parse HEAD)

added_git checkout -q -b none "$first"
put_file "$added_repo/api/x.go" "package x"
added_git add -A && added_git commit -q -m none
none=$(added_git rev-parse HEAD)

added_git checkout -q -b notes "$first"
put_file "$added_repo/db/migrations/notes.md" "notes"
added_git add -A && added_git commit -q -m notes
notes=$(added_git rev-parse HEAD)

run_case "added: an added migration and one corrected in place are named; the base's own is not" 0 "000001 000003" "" in_repo "$added_repo" added "$base" "$head"
run_case "added: two added migrations, sorted" 0 "000003 000004" "" in_repo "$added_repo" added "$base" "$two"
run_case "added: a migration renamed onto a new number counts as added" 0 "000005" "" in_repo "$added_repo" added "$base" "$renamed"
run_case "added: nothing added prints an empty line" 0 "" "" in_repo "$added_repo" added "$base" "$none"
run_case "added: a file under db/migrations that is not a migration does not count" 0 "" "" in_repo "$added_repo" added "$base" "$notes"
run_case "added: an unknown sha is red" 1 "*" "::error::" in_repo "$added_repo" added "$base" ffffffffffffffffffffffffffffffffffffffff
run_case "added: one argument is usage" 2 "*" "" in_repo "$added_repo" added "$base"
run_case "an unknown subcommand is usage" 2 "*" "" in_repo "$added_repo" promote

s1=$(printf '1%.0s' $(seq 40))
s2=$(printf '2%.0s' $(seq 40))
p1=$(printf 'a%.0s' $(seq 40))
p2=$(printf 'b%.0s' $(seq 40))
p3=$(printf 'c%.0s' $(seq 40))
p4=$(printf 'd%.0s' $(seq 40))

rollback_jobs() {
  local conclusion=$1 ended=$2
  printf '{"jobs":[{"name":"API to Container Apps","conclusion":"%s","completed_at":"%s"}]}' "$conclusion" "$ended"
}
one_rollback() {
  local title=$1 conclusion=$2 ended=$3 path=${4:-$rollbacks_path}
  gh_answer "$path" "{\"workflow_runs\":[{\"id\":31,\"display_title\":\"$title\"}]}"
  gh_answer "$(jobs_path 31)" "$(rollback_jobs "$conclusion" "$ended")"
}
two_rollbacks() {
  local newer=$1 older=$2
  gh_answer "$rollbacks_path" "{\"workflow_runs\":[{\"id\":32,\"display_title\":\"Roll back prod to $newer\"},{\"id\":31,\"display_title\":\"Roll back prod to $older\"}]}"
}

old_shas_fixture() {
  gh_reset
  gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":14,\"head_sha\":\"$p4\"},{\"id\":13,\"head_sha\":\"$p3\"},{\"id\":12,\"head_sha\":\"$p2\"},{\"id\":11,\"head_sha\":\"$p1\"}]}"
  gh_answer "$(jobs_path 14)" "$(production_jobs failure)"
  gh_answer "$(jobs_path 13)" "$(production_jobs skipped)"
  gh_answer "$(jobs_path 12)" "$(production_jobs success failure)"
  gh_answer "$(jobs_path 11)" "$(production_jobs success)"
  gh_answer "$staging_runs_path" "{\"workflow_runs\":[{\"id\":22,\"head_sha\":\"$s1\"},{\"id\":21,\"head_sha\":\"$s2\"}]}"
  gh_answer "$(jobs_path 22)" "$(staging_jobs success)"
  gh_answer "$(jobs_path 21)" "$(staging_jobs success)"
}

old_shas_fixture
run_case "old-shas: production is the newest main run whose API deploy job passed, whatever the run's own result" 0 "$s1 staging"$'\n'"$p2 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture
gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":12,\"head_sha\":\"$s1\"}]}"
run_case "old-shas: production on the base commit is checked once" 0 "$s1 staging and production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture
for run in 11 12; do gh_answer "$(jobs_path $run)" "$(production_jobs failure)"; done
run_case "old-shas: no production deploy found is red" 1 "*" "no run deployed the API to production" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_answer "$(jobs_path 12)" "$(production_jobs skipped)$(production_jobs success)"
run_case "old-shas: a main run whose second attempt stopped before the API job still deployed in its first" 0 "$s1 staging"$'\n'"$p2 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_drop "$runs_path"
run_case "old-shas: a failed runs read is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_drop "$(jobs_path 12)"
run_case "old-shas: a failed jobs read is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
old_shas_fixture
gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":12,\"head_sha\":\"abc\"}]}"
run_case "old-shas: a run sha that is not 40 hex is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
old_shas_fixture; one_rollback "Roll back prod to $p1" success 2026-12-01T10:00:01Z
run_case "old-shas: after a rollback production is the commit it went back to" 0 "$s1 staging"$'\n'"$p1 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; one_rollback "Roll back prod to $p1" success 2026-12-01T09:59:59Z
run_case "old-shas: a deploy after the rollback serves again" 0 "$s1 staging"$'\n'"$p2 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; one_rollback "Roll back prod to $p1" failure 2026-12-01T10:00:01Z
run_case "old-shas: a rollback whose API job failed changed nothing" 0 "$s1 staging"$'\n'"$p2 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; one_rollback "Roll back prod to $p1" success 2026-12-01T10:00:01Z
gh_answer "$(jobs_path 31)" "$(rollback_jobs failure 2026-12-02T10:00:00Z)$(rollback_jobs success 2026-12-01T10:00:01Z)"
run_case "old-shas: a rollback that passed and then failed when run again still serves" 0 "$s1 staging"$'\n'"$p1 production" "" bash "$script" old-shas o/r "$s1"
gh_answer "$(jobs_path 31)" "$(rollback_jobs success 2026-12-01T10:00:01Z)$(rollback_jobs success 2026-12-01T09:00:00Z)"
run_case "old-shas: of a rollback's attempts that passed, the one that ended last counts" 0 "$s1 staging"$'\n'"$p1 production" "" bash "$script" old-shas o/r "$s1"
for title in Deploy "Roll back staging to $p1" "Roll back prod to abc" "Roll back prod to $p1 now"; do
  old_shas_fixture; one_rollback "$title" success 2026-12-01T10:00:01Z
  run_case "old-shas: a newer rollback titled '$title' is red" 1 "*" "is titled '$title'" bash "$script" old-shas o/r "$s1"
done
old_shas_fixture
two_rollbacks "$p2" "$p1"
gh_answer "$(jobs_path 32)" "$(rollback_jobs success 2026-12-02T10:00:00Z)"
gh_answer "$(jobs_path 31)" "$(rollback_jobs success 2026-12-03T10:00:00Z)"
run_case "old-shas: an older rollback that was run again last is the one that serves" 0 "$s1 staging"$'\n'"$p1 production" "" bash "$script" old-shas o/r "$s1"
two_rollbacks "$p1" "$p2"
gh_answer "$(jobs_path 31)" "$(rollback_jobs success 2026-12-01T10:00:01Z)"
run_case "old-shas: of two rollbacks, the newer one serves when it also ended last" 0 "$s1 staging"$'\n'"$p1 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; one_rollback Deploy success 2026-12-01T09:59:59Z
run_case "old-shas: an older rollback's title is not needed" 0 "$s1 staging"$'\n'"$p2 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_drop "$rollbacks_path"
run_case "old-shas: a failed read of the rollbacks is red" 1 "*" "cannot read the rollbacks" bash "$script" old-shas o/r "$s1"
old_shas_fixture; one_rollback "Roll back staging to $s2" success 2026-12-01T10:00:01Z "$staging_rollbacks_path"
run_case "old-shas: after a rollback staging is the commit it went back to, and the base commit is tested too" 0 "$s2 staging"$'\n'"$p2 production"$'\n'"$s1 base commit" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; one_rollback "Roll back staging to $s2" success 2026-12-01T09:59:59Z "$staging_rollbacks_path"
run_case "old-shas: a staging deploy after the rollback serves again" 0 "$s1 staging"$'\n'"$p2 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; one_rollback "Roll back staging to $p2" success 2026-12-01T10:00:01Z "$staging_rollbacks_path"
run_case "old-shas: staging and production on one commit that is not the base commit" 0 "$p2 staging and production"$'\n'"$s1 base commit" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; one_rollback "Roll back prod to $s2" success 2026-12-01T10:00:01Z "$staging_rollbacks_path"
run_case "old-shas: a rollback on develop that names production is red" 1 "*" "staging's image is unknown" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_answer "$(jobs_path 22)" "$(staging_jobs null)"
run_case "old-shas: while the base commit is not deployed, what staging serves and the base commit are both tested" 0 "$s2 staging"$'\n'"$p2 production"$'\n'"$s1 base commit" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; for run in 21 22; do gh_answer "$(jobs_path $run)" "$(staging_jobs failure)"; done
run_case "old-shas: no staging deploy found is red" 1 "*" "no run deployed the API to staging" bash "$script" old-shas o/r "$s1"
for path in "$staging_runs_path" "$staging_rollbacks_path"; do
  old_shas_fixture; gh_drop "$path"
  run_case "old-shas: a failed read of ${path#*workflows/} is red" 1 "*" "staging's image is unknown" bash "$script" old-shas o/r "$s1"
done
run_case "old-shas: a base that is not 40 hex is usage" 2 "*" "" bash "$script" old-shas o/r abc
run_case "old-shas: a repo that is not owner/name is usage" 2 "*" "" bash "$script" old-shas 'o/r;x' "$s1"

static_ok=1
for environment in staging production; do
  [ "$(tr -d '\r' <"$here/../.github/workflows/ci.yml" | grep -c "^    name: Deploy $environment\$")" -eq 1 ] || static_ok=0
done
[ "$(tr -d '\r' <"$here/../.github/workflows/deploy.yml" | grep -c '^    name: API to Container Apps$')" -eq 1 ] || static_ok=0
if [ "$static_ok" -eq 1 ]; then
  echo "ok: old-shas: the job names in these cases are the workflows' own"
else
  echo "FAIL: old-shas: the job names in these cases are the workflows' own"; fails=$((fails + 1))
fi
if grep -qxF 'run-name: Roll back ${{ inputs.target }} to ${{ inputs.image_sha }}' <(tr -d '\r' <"$here/../.github/workflows/deploy.yml"); then
  echo "ok: old-shas: the title it reads is the one that a rollback run gets"
else
  echo "FAIL: old-shas: the title it reads is the one that a rollback run gets"; fails=$((fails + 1))
fi

readyz_reset() { rm -f "$work"/readyz* "$work/curl-calls"; }
readyz() { local part=$1 text=$2; printf '%s' "$text" >"$work/readyz.$part"; }
ready_body() {
  local version=$1 dirty=$2 image_head=$3 sha=${4:-$s1}
  printf '{"status":"ready","sha":"%s","revision":"","schemaVersion":%s,"schemaDirty":%s,"schemaHead":%s}' "$sha" "$version" "$dirty" "$image_head"
}
api_url=http://localhost:18080

readyz_reset; readyz code 200; readyz body "$(ready_body 80 false 80)"
run_case "ready: clean and at the image's head" 0 "*" "" bash "$script" ready "$api_url" "$s1" 5
readyz_reset; readyz code 200; readyz body "$(ready_body 83 false 80)"
run_case "ready: clean and above the image's head" 0 "*" "" bash "$script" ready "$api_url" "$s1" 5
readyz_reset; readyz code 200; readyz body "$(ready_body 79 false 80)"
run_case "ready: behind the image's head" 1 "*" "did not answer ready" bash "$script" ready "$api_url" "$s1" 1
readyz_reset; readyz code 200; readyz body "$(ready_body 83 true 80)"
run_case "ready: dirty" 1 "*" "schemaDirty=true" bash "$script" ready "$api_url" "$s1" 1
readyz_reset; readyz code 200; readyz body "$(ready_body 80 false 80 "$p1")"
run_case "ready: another sha" 1 "*" "did not answer ready" bash "$script" ready "$api_url" "$s1" 1
readyz_reset; readyz code 200; readyz body "{\"status\":\"ready\",\"sha\":\"$s1\"}"
run_case "ready: no schema fields" 1 "*" "did not answer ready" bash "$script" ready "$api_url" "$s1" 1
readyz_reset; readyz code 200; readyz body "serving $(ready_body 80 false 80)"
run_case "ready: a body that is not JSON" 1 "*" "sha=none" bash "$script" ready "$api_url" "$s1" 1
readyz_reset; readyz 1.code 503; readyz 1.body '{"status":"unready"}'; readyz code 200; readyz body "$(ready_body 80 false 80)"
run_case "ready: unready, then ready" 0 "*" "" bash "$script" ready "$api_url" "$s1" 5
readyz_reset; readyz 1.code 000; readyz 1.exit 7; readyz code 200; readyz body "$(ready_body 80 false 80)"
run_case "ready: no answer (000, exit 7), then ready" 0 "*" "" bash "$script" ready "$api_url" "$s1" 5
run_case "ready: a timeout that is not a number is usage" 2 "*" "" bash "$script" ready "$api_url" "$s1" soon

go_logs="$work/go-logs"
mkdir -p "$go_logs"
{ go_event pass p TestA; go_event pass p; } >"$go_logs/pass.json"
{ go_event pass p TestA; go_event fail p TestB; go_event fail p; } >"$go_logs/one.json"
{ go_event pass p TestA; go_event fail p TestB; go_event fail p TestB/case_one; go_event fail p; } >"$go_logs/sub.json"
{ go_event pass p TestA; go_event pass p; go_event fail q; } >"$go_logs/main.json"
sed 's/$/\r/' "$go_logs/one.json" >"$go_logs/crlf.json"
{ echo "not json at all"; echo "FAIL p 0.1s"; cat "$go_logs/one.json"; } >"$go_logs/noise.json"
{ go_event pass p TestA; go_event skip p TestC; } >"$go_logs/skip.json"
{ go_event pass p TestA; go_event skip z; } >"$go_logs/notests.json"
{ go_event pass p; printf '{"Action":"output","Package":"p","Output":"ok\\n"}\n'; } >"$go_logs/nopass.json"

run_case "failures: all passing lists nothing" 0 "" "" bash "$script" failures "$go_logs/pass.json"
run_case "failures: a failing test is listed by package and name, without its package line" 0 "p TestB" "" bash "$script" failures "$go_logs/one.json"
run_case "failures: a failing subtest lists itself and its parent" 0 "p TestB"$'\n'"p TestB/case_one" "" bash "$script" failures "$go_logs/sub.json"
run_case "failures: a package that fails with no test failing is listed by package" 0 "q" "" bash "$script" failures "$go_logs/main.json"
run_case "failures: CR LF lines read as LF" 0 "p TestB" "" bash "$script" failures "$go_logs/crlf.json"
run_case "failures: a line that is not JSON is passed over" 0 "p TestB" "" bash "$script" failures "$go_logs/noise.json"
run_case "failures: a skipped test is red" 1 "*" "TestC" bash "$script" failures "$go_logs/skip.json"
run_case "failures: a package with no test files is not a skip" 0 "" "" bash "$script" failures "$go_logs/notests.json"
run_case "failures: no test passed is red" 1 "*" "no test passed" bash "$script" failures "$go_logs/nopass.json"
run_case "failures: a missing file is red" 1 "*" "::error::" bash "$script" failures "$go_logs/absent.json"
run_case "failures: no file is usage" 2 "*" "" bash "$script" failures

rm -f "$work/jq-calls"
run_case "failures: a jq failure on the failing tests is red with an error line" 1 "*" "::error::" \
  env PATH="$work/jqshim:$PATH" JQ_FAIL_MATCH='$tested' bash "$script" failures "$go_logs/one.json"

bodies="$work/bodies"
mkdir -p "$bodies"
printf 'Prose.\nTwo-release change: 000082\n' >"$bodies/one"
printf 'Two-release change: 000082, 000083\n' >"$bodies/two"
printf 'Two-release change: 82\n' >"$bodies/short"
printf 'Prose.\r\nTwo-release change: 000082\r\nMore prose.\r\n' >"$bodies/crlf"
printf '   Two-release change: 000082\n' >"$bodies/indented"
printf 'This is not a Two-release change: 000082\n' >"$bodies/midline"
tr -d '\r' <"$here/../.github/pull_request_template.md" | grep -F -- '**Migration:**' >"$bodies/template"
[ -s "$bodies/template" ] || { echo "FAIL: setup: the PR template has no Migration line, so its case would prove nothing"; exit 1; }
: >"$bodies/empty"

run_case "escape: the line names the one added migration" 0 "*" "" bash "$script" escape "$bodies/one" 000082
run_case "escape: two named, comma separated" 0 "*" "" bash "$script" escape "$bodies/two" 000082 000083
run_case "escape: one of two named" 1 "*" "000083" bash "$script" escape "$bodies/one" 000082 000083
run_case "escape: numbers compare as numbers" 0 "*" "" bash "$script" escape "$bodies/short" 000082
run_case "escape: a CR LF body" 0 "*" "" bash "$script" escape "$bodies/crlf" 000082
run_case "escape: leading spaces are allowed" 0 "*" "" bash "$script" escape "$bodies/indented" 000082
run_case "escape: the phrase mid-line is not the line" 1 "*" "000082" bash "$script" escape "$bodies/midline" 000082
run_case "escape: the PR template's own Migration line is not the line" 1 "*" "000082" bash "$script" escape "$bodies/template" 000082
run_case "escape: an empty body" 1 "*" "000082" bash "$script" escape "$bodies/empty" 000082
run_case "escape: no number is usage" 2 "*" "" bash "$script" escape "$bodies/one"

printf 'Two-release change: 000083, see TYRE-82\n' >"$bodies/ticket"
printf 'Two-release change: 000083 (PR #82)\n' >"$bodies/prnum"
printf 'Two-release change: 000083, column dropped in 82 rows\n' >"$bodies/prose"
printf 'Two-release change: 18446744073709551698\n' >"$bodies/wrap"
printf 'Two-release change: 000082.\n' >"$bodies/stop"
printf 'Two-release change:000082\n' >"$bodies/nospace"
printf 'Two-release change: 000082 000083\n' >"$bodies/spaced"
printf 'Two-release change:\n' >"$bodies/bare"
run_case "escape: a ticket key on the line names nothing" 1 "*" "000082" bash "$script" escape "$bodies/ticket" 000082
run_case "escape: a PR number on the line names nothing" 1 "*" "000082" bash "$script" escape "$bodies/prnum" 000082
run_case "escape: a number in prose after the list names nothing" 1 "*" "000082" bash "$script" escape "$bodies/prose" 000082
run_case "escape: a number past 64 bits does not wrap onto a migration" 1 "*" "000082" bash "$script" escape "$bodies/wrap" 000082
run_case "escape: a full stop after the list is allowed" 0 "*" "" bash "$script" escape "$bodies/stop" 000082
run_case "escape: no space after the colon is allowed" 0 "*" "" bash "$script" escape "$bodies/nospace" 000082
run_case "escape: a list separated by spaces" 0 "*" "" bash "$script" escape "$bodies/spaced" 000082 000083
run_case "escape: the phrase with no list" 1 "*" "000082" bash "$script" escape "$bodies/bare" 000082

printf 'Two-release change: 000083. 82 rows are rewritten.\n' >"$bodies/stopprose"
printf 'Two-release change: 000083, 82 rows rewritten\n' >"$bodies/commaprose"
printf 'Two-release change: 000082,000083\n' >"$bodies/tight"
printf 'Two-release change: 000082 , 000083. \n' >"$bodies/loose"
printf 'Two-release change: 000082. 000083\n' >"$bodies/midstop"
run_case "escape: a sentence after the full stop names nothing" 1 "not named: 000082 000083" "" bash "$script" escape "$bodies/stopprose" 000082 000083
run_case "escape: a clause after a comma names nothing" 1 "not named: 000082 000083" "" bash "$script" escape "$bodies/commaprose" 000082 000083
run_case "escape: a ticket key leaves the list unnamed too" 1 "not named: 000083" "" bash "$script" escape "$bodies/ticket" 000083
run_case "escape: a PR number leaves the list unnamed too" 1 "not named: 000083" "" bash "$script" escape "$bodies/prnum" 000083
run_case "escape: prose after the list leaves it unnamed too" 1 "not named: 000083" "" bash "$script" escape "$bodies/prose" 000083
run_case "escape: a comma with no space separates" 0 "" "" bash "$script" escape "$bodies/tight" 000082 000083
run_case "escape: spaces round a comma and after the full stop are allowed" 0 "" "" bash "$script" escape "$bodies/loose" 000082 000083
printf 'Two-release change: `000082`, `000083`\n' >"$bodies/code"
printf 'Two-release change: `000082, 000083`.\n' >"$bodies/codelist"
printf 'Two-release change: `000083, see TYRE-82`\n' >"$bodies/codeprose"
run_case "escape: numbers set as code are named" 0 "" "" bash "$script" escape "$bodies/code" 000082 000083
run_case "escape: a list set as one code span is named" 0 "" "" bash "$script" escape "$bodies/codelist" 000082 000083
run_case "escape: prose set as code names nothing" 1 "not named: 000083" "" bash "$script" escape "$bodies/codeprose" 000083
printf '`Two-release change:` 000082\n' >"$bodies/codephrase"
printf '`Two-release change: 000082`\n' >"$bodies/codeline"
run_case "escape: the phrase set as code, as the template writes it" 0 "" "" bash "$script" escape "$bodies/codephrase" 000082
run_case "escape: the whole line set as code" 0 "" "" bash "$script" escape "$bodies/codeline" 000082
printf 'Two-release change: 000082,\xc2\xa0000083\n' >"$bodies/nbsp"
printf 'Two-release change:\t000082\t000083\n' >"$bodies/tabs"
run_case "escape: a non-breaking space names nothing" 1 "not named: 000082 000083" "" bash "$script" escape "$bodies/nbsp" 000082 000083
run_case "escape: tabs separate" 0 "" "" bash "$script" escape "$bodies/tabs" 000082 000083
printf 'Prose.\nTwo-release change: 000082, 000083' >"$bodies/noeol"
run_case "escape: a last line with no newline is read" 0 "" "" bash "$script" escape "$bodies/noeol" 000082 000083
run_case "escape: a full stop before the last number names nothing" 1 "not named: 000082 000083" "" bash "$script" escape "$bodies/midstop" 000082 000083

finish migration-compat

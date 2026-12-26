#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/migration-compat.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/home" "$work/gh"

export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=files GIT_AUTHOR_EMAIL=files@example.test
export GIT_COMMITTER_NAME=files GIT_COMMITTER_EMAIL=files@example.test

fails=0

run_case() {
  local name=$1 want=$2 want_out=$3 frag=$4 out err got why=""
  shift 4
  rm -f "$work/bad-call"
  out=$("$@" 2>"$work/stderr")
  got=$?
  err=$(cat "$work/stderr")
  if [ -e "$work/bad-call" ]; then
    why="stub: $(cat "$work/bad-call")"
  elif [ "$got" -ne "$want" ]; then
    why="exit $got, wanted $want"
  elif [ "$want_out" != "*" ] && [ "$out" != "$want_out" ]; then
    why="stdout '$out', wanted '$want_out'"
  fi
  if [ -z "$why" ] && [ -n "$frag" ] && [[ "$out
$err" != *"$frag"* ]]; then
    why="no '$frag' in the output"
  fi
  if [ -n "$why" ]; then
    echo "FAIL: $name ($why)"
    printf '%s\n%s\n' "$out" "$err" | sed 's/^/    /'
    fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}

cat >"$work/bin/gh" <<'EOF'
#!/usr/bin/env bash
if [ "$#" -ne 4 ] || [ "$1" != api ] || [ "$3" != --jq ]; then
  echo "unexpected gh call: $*" >>"$STUB_DIR/bad-call"; exit 3
fi
f="$STUB_DIR/gh/${2//[\/?&=.]/_}.json"
[ -f "$f" ] || { echo "HTTP 404: Not Found" >&2; exit 1; }
jq -r "$4" <"$f" | tr -d '\r'
EOF
chmod +x "$work/bin/gh"
export STUB_DIR="$work" PATH="$work/bin:$PATH"
[ "$(command -v gh)" = "$work/bin/gh" ] \
  || { echo "FAIL: gh on PATH is '$(command -v gh)', not the stub, so no case can run"; exit 1; }

gh_answer() { printf '%s' "$2" >"$work/gh/${1//[\/?&=.]/_}.json"; }
gh_drop() { rm -f "$work/gh/${1//[\/?&=.]/_}.json"; }

m="$work/m"
mg() { git -C "$m" "$@"; }
sql() { mkdir -p "$m/db/migrations"; printf '%s\n' "${2:-select 1;}" >"$m/db/migrations/$1.sql"; }
drop() { rm "$m/db/migrations/$1.sql"; }
rename() { mv "$m/db/migrations/$1.sql" "$m/db/migrations/$2.sql"; }
save() { mg add -A && mg commit -q --allow-empty -m "$1" && mg rev-parse HEAD; }
set_develop() { mg update-ref refs/remotes/origin/develop "$1"; }
git init -q -b work "$m"
sql 000001_a.up "select 1;"; sql 000001_a.down; sql 000002_b.up "select 2;"; sql 000002_b.down
m1=$(save m1)
sql 000003_c.up "select 3;"
m2=$(save m2)

runs_of() { echo "repos/o/r/actions/workflows/ci.yml/runs?branch=$1&event=push&per_page=100"; }
jobs_of() { echo "repos/o/r/actions/runs/$1/jobs?filter=all&per_page=100"; }
# The push runs of a branch, newest first, each <commit> or <commit>:<how its Migrate step ended>.
ran() {
  local branch=$1 run id=0 out="" where="Deploy staging"
  shift
  [ "$branch" = develop ] || where="Deploy production"
  for run in "$@"; do
    id=$((id + 1))
    out+="${out:+,}{\"id\":$id,\"head_sha\":\"${run%%:*}\"}"
    [[ "$run" == *:* ]] || run+=:success
    gh_answer "$(jobs_of $id)" "{\"jobs\":[{\"name\":\"Go\",\"steps\":[{\"name\":\"Migrate\",\"conclusion\":\"success\"}]},
      {\"name\":\"$where / API to Container Apps\",\"steps\":[{\"name\":\"Guard\",\"conclusion\":\"success\"},{\"name\":\"Migrate\",\"conclusion\":\"${run##*:}\"}]}]}"
  done
  gh_answer "$(runs_of "$branch")" "{\"workflow_runs\":[$out]}"
}
merged_with() {
  gh_answer "repos/o/r/commits/$1/pulls" "$(printf '%s' "$2" | jq -Rs '[{body: ., merged_at: "2026-01-01T00:00:00Z", base: {ref: "develop"}}, {body: "Failed migration: 3, 4", merged_at: null, base: {ref: "develop"}}]')"
}
body() { gh_answer repos/o/r/pulls/7 "$(printf '%s' "$1" | jq -Rs '{body: .}')"; }

# A pull request that left develop at $1, checked as GitHub merges it into $2.
pr_from() {
  local left=$1 onto=$2 topic
  shift 2
  mg checkout -q --detach "$left"
  "$@"
  topic=$(save topic)
  mg checkout -q --detach "$onto"
  mg merge -q --no-ff -m merge "$topic" || { echo "FAIL: setup: the topic did not merge"; exit 1; }
  set_develop "$onto"
}
pull_request() { (cd "$m" && REPO=o/r PR_NUMBER=7 bash "$script" pull-request); }
pushed() { mg checkout -q --detach "$1" && (cd "$m" && REPO=o/r bash "$script" push develop "$2"); }

ran develop "$m2:failure" "$m1"
body "Prose."

next_two() { sql 000004_d.up; sql 000005_e.up; }
pr_from "$m2" "$m2" next_two
run_case "pull-request: the next numbers pass" 0 "*" "" pull_request
below() { sql 000003_x.up; }
pr_from "$m2" "$m2" below
run_case "pull-request: the head's own number is refused, with the file and the head" 1 "*" "000003_x.up.sql is numbered at or below 3," pull_request
pr_from "$m1" "$m2" below
run_case "pull-request: a number that develop took after the branch left it is refused" 1 "*" "000003_x.up.sql is numbered at or below 3," pull_request
no_down() { drop 000001_a.down; drop 000002_b.down; }
pr_from "$m2" "$m2" no_down
run_case "pull-request: down files may go" 0 "*" "" pull_request

change_b() { sql 000002_b.up "select 22;"; }
delete_b() { drop 000002_b.up; }
rename_b() { rename 000002_b.up 000004_b.up; }
change_c() { sql 000003_c.up "select 33;"; }
delete_c() { drop 000003_c.up; }
replace_c() { drop 000003_c.up; sql 000003_fixed.up "select 33;"; }
for change in change_b delete_b rename_b change_c delete_c replace_c; do
  pr_from "$m2" "$m2" "$change"
  file=000002_b; [[ "$change" == *_b ]] || file=000003_c
  run_case "pull-request: $change, a merged migration, is refused" 1 "*" "$file.up.sql is already on develop" pull_request
done
body $'Prose.\r\nFailed migration: 000003\r\n'
for change in change_c delete_c replace_c; do
  pr_from "$m2" "$m2" "$change"
  run_case "pull-request: $change passes when the body says that it failed" 0 "*" "000003_c.up.sql failed on staging" pull_request
done
both() { change_b; change_c; }
pr_from "$m2" "$m2" both
run_case "pull-request: the line for the failed one does not free another file" 1 "*" "000002_b.up.sql is already on develop" pull_request
body "Failed migration: 000002, 000003"
for change in change_b delete_b; do
  pr_from "$m2" "$m2" "$change"
  run_case "pull-request: $change is refused when the line names it, as staging has run it" 1 "*" "000002_b.up.sql is already on develop" pull_request
done
pr_from "$m2" "$m2" change_c
for line in "Failed migration: 000002" "Failed migration: the third" "Failed migration:" "Not a Failed migration: 000003" "Two-release change: 000003"; do
  body "$line"
  run_case "pull-request: the line '$line' does not free 000003" 1 "*" "000003_c.up.sql is already on develop" pull_request
done
body "$(tr -d '\r' <"$here/../.github/pull_request_template.md")"
run_case "pull-request: the template's own words do not free the failed one" 1 "*" "000003_c.up.sql is already on develop" pull_request
gh_drop repos/o/r/pulls/7
run_case "pull-request: a body that cannot be read is red" 1 "*" "cannot read the body" pull_request
body "Prose."; gh_drop "$(runs_of develop)"
run_case "pull-request: push runs that cannot be read are red" 1 "*" "cannot read the push runs" pull_request
body "Failed migration: 000003"
ran develop "$m2" "$m1"
run_case "pull-request: the line does not free the highest once staging has run it" 1 "*" "staging has run it" pull_request
ran develop "$m2:failure" "$m1:cancelled"
run_case "pull-request: the line frees nothing when no deploy is known to have migrated" 1 "*" "000003_c.up.sql is already on develop" pull_request
ran develop "$m2:failure" "$m1"
gh_drop "$(jobs_of 2)"
run_case "pull-request: a deploy that cannot be read is red" 1 "*" "cannot read the jobs" pull_request

mg checkout -q --detach "$m2"
sql 000004_d.up "select 4;"
above=$(save above)
ran develop "$above:failure" "$m2:failure" "$m1"
move_c() { drop 000003_c.up; sql 000005_fixed.up "select 33;"; }
for change in change_c delete_c replace_c move_c; do
  body "Failed migration: 000003"
  pr_from "$above" "$above" "$change"
  repaired=$(mg rev-parse HEAD)
  run_case "pull-request: $change passes when another migration merged above the failed one" 0 "*" "000003_c.up.sql failed on staging" pull_request
  merged_with "$repaired" "Failed migration: 000003"
  run_case "push: $change passes above it too" 0 "*" "" pushed "$repaired" "$above"
  mg checkout -q --detach "$repaired"
  after=$(save after)
  run_case "push: the push after $change passes, while no deploy has worked" 0 "*" "" pushed "$after" "$repaired"
  ran develop "$repaired" "$above:failure" "$m2:failure" "$m1"
  run_case "push: the push after $change passes, once staging has run it" 0 "*" "" pushed "$after" "$repaired"
  ran develop "$above:failure" "$m2:failure" "$m1"
  merged_with "$repaired" "Prose."
  run_case "push: $change is refused when its pull request had no line" 1 "*" "000003_c.up.sql changed after it merged" pushed "$repaired" "$above"
done
gh_drop "repos/o/r/commits/$repaired/pulls"
run_case "push: a pull request that cannot be read is red" 1 "*" "cannot read the pull request of" pushed "$repaired" "$above"
body "Failed migration: 000003"
pr_from "$above" "$above" below
run_case "pull-request: the line frees no number while the failed file stays" 1 "*" "000003_x.up.sql is numbered at or below 4," pull_request
ran develop "$m2:failure" "$m1"
body "Prose."

mg checkout -q --detach "$m2"
sql 000004_d.up "select 4;"
stack=$(save stack)
change_d() { sql 000004_d.up "select 44;"; }
pr_from "$stack" "$stack" change_d
set_develop "$m2"
run_case "pull-request: a migration that only a feature branch holds may change" 0 "*" "" pull_request
mg update-ref -d refs/remotes/origin/develop
run_case "pull-request: no origin/develop is red" 1 "*" "cannot find where this branch left" pull_request
set_develop "$m2"
run_case "pull-request: no pull request number is red" 1 "*" "PR_NUMBER" env -C "$m" REPO=o/r bash "$script" pull-request
run_case "pull-request: no repository is red" 1 "*" "REPO" env -C "$m" PR_NUMBER=7 bash "$script" pull-request
empty=$(mg commit-tree -m empty "$(mg mktree </dev/null)")
mg checkout -q --detach "$empty"; set_develop "$empty"
run_case "pull-request: a base with no migration is red" 1 "*" "holds no up migration" pull_request

run_case "push: the next number passes" 0 "*" "" pushed "$m2" "$m1"
ran develop "$m2" "$m1"
mg checkout -q --detach "$m2"
sql 000003_late.up "select 9;"
late=$(save late)
run_case "push: a number below the last push's head is refused, with the file and the head" 1 "*" "000003_late.up.sql merged after 3," pushed "$late" "$m2"
sql later.notes
after=$(save after)
ran develop "$after:skipped" "$late:skipped" "$m2" "$m1"
run_case "push: it is still refused on the next push, when its own run was cancelled" 1 "*" "000003_late.up.sql merged after 3," pushed "$after" "$late"
move_late() { rename 000003_late.up 000004_late.up; }
pr_from "$after" "$after" move_late
run_case "pull-request: a file that merged too low may take the next number" 0 "*" "merged below a higher number" pull_request
moved=$(mg rev-parse HEAD)
run_case "push: once it has the next number, the push passes" 0 "*" "" pushed "$moved" "$after"
change_late() { sql 000003_late.up "select 99;"; }
pr_from "$after" "$after" change_late
run_case "pull-request: a file that merged too low may not change where it is" 1 "*" "000003_late.up.sql is already on develop" pull_request

restore_c() { drop 000003_other.up 2>/dev/null; sql 000003_c.up "select 3;"; }
rename_c() { rename 000003_c.up 000003_other.up; }
body "Prose."
for change in change_c rename_c delete_c; do
  ran develop "$m2" "$m1"
  pr_from "$m2" "$m2" "$change"
  stale=$(mg rev-parse HEAD)
  run_case "push: $change, merged on a check from before the migration did, is refused" 1 "*" "000003_c.up.sql changed after it merged, and the database of develop has run it" pushed "$stale" "$m2"
  mg checkout -q --detach "$stale"
  sql 000004_d.up "select 4;"
  after=$(save after)
  ran develop "$after:skipped" "$stale:skipped" "$m2" "$m1"
  run_case "push: $change is still refused on the next push" 1 "*" "000003_c.up.sql changed after it merged" pushed "$after" "$stale"
  merged_with "$stale" "Failed migration: 000003"
  run_case "push: the line does not excuse $change once staging has run the file" 1 "*" "000003_c.up.sql changed after it merged" pushed "$stale" "$m2"
  pr_from "$after" "$after" restore_c
  restored=$(mg rev-parse HEAD)
  run_case "pull-request: a pull request may put back what $change did" 0 "*" "" pull_request
  run_case "push: once $change is put back, the push passes" 0 "*" "" pushed "$restored" "$after"
done
mg branch -qf main "$m2"
ran main "$m2" "$m1"
pr_from "$m2" "$m2" change_c
run_case "push: production's own deploys count on main" 1 "*" "the database of main has run it" \
  env -C "$m" REPO=o/r bash "$script" push main "$m2"
run_case "push: a branch that nothing deploys is red" 1 "*" "no deploy follows" env -C "$m" REPO=o/r bash "$script" push other "$m2"

body "Failed migration: 000003"
ran develop "$m2:failure" "$m1"
pr_from "$m2" "$m2" replace_c
replaced=$(mg rev-parse HEAD)
merged_with "$replaced" "Failed migration: 000003"
run_case "push: a failed migration replaced under its own number passes" 0 "*" "" pushed "$replaced" "$m2"
zeros=0000000000000000000000000000000000000000
run_case "push: a commit before the push that is not here is red" 1 "*" "is not in this checkout's history" pushed "$m2" "$zeros"
ran develop "$zeros" "$m1"
run_case "push: a run of a commit that is not here is passed over" 0 "*" "" pushed "$m2" "$m1"
gh_drop "$(runs_of develop)"
run_case "push: push runs that cannot be read are red" 1 "*" "cannot read the push runs" pushed "$m2" "$m1"
run_case "push: one argument is usage" 2 "*" "" bash "$script" push develop

ci=$(tr -d '\r' <"$here/../.github/workflows/ci.yml")
ci_job() { awk -v j="  $1:" '$0 == j {on=1; next} on && /^  [^ ]/ {on=0} on' <<<"$ci"; }
job=$(ci_job migration-changes)
holds() { grep -qxF -- "$2" <<<"$1" && echo 0 || echo 1; }
expect_ci() {
  if [ "$2" -eq 0 ]; then echo "ok: ci.yml: $1"; else echo "FAIL: ci.yml: $1"; fails=$((fails + 1)); fi
}
expect_ci "a pull request runs its check" "$(holds "$job" '        run: bash scripts/migration-compat.sh pull-request')"
expect_ci "a push runs its check" "$(holds "$job" '        run: bash scripts/migration-compat.sh push "$BRANCH" "$BEFORE"')"
expect_ci "the statement lint tests itself" "$(holds "$job" '          node scripts/check-migration-statements.mjs --self-test')"
expect_ci "the statement lint runs" "$(holds "$job" '          node scripts/check-migration-statements.mjs')"
expect_ci "the job has no condition of its own and cannot pass on a failure" "$(! grep -qE '^    if:|continue-on-error' <<<"$job"; echo $?)"
expect_ci "each event has its one condition" "$([ "$(grep -cxF "        if: github.event_name == 'push'" <<<"$job")" -eq 1 ] \
  && [ "$(grep -cxF "        if: github.event_name == 'pull_request'" <<<"$job")" -eq 2 ] && [ "$(grep -c '^        if:' <<<"$job")" -eq 3 ]; echo $?)"
deploy_yml=$(tr -d '\r' <"$here/../.github/workflows/deploy.yml")
expect_ci "the deploys have the names that the push check looks for" "$([ "$(holds "$(ci_job deploy-staging)" '    name: Deploy staging')$(holds "$(ci_job deploy-prod)" '    name: Deploy production')$(
  holds "$deploy_yml" '    name: API to Container Apps')$(holds "$deploy_yml" '      - name: Migrate')" = 0000 ]; echo $?)"
for deploy in deploy-staging deploy-prod; do
  expect_ci "$deploy waits for it" "$(ci_job "$deploy" | grep -qE '^    needs: \[.*\bmigration-changes\b'; echo $?)"
done

[ "$fails" -eq 0 ] || { echo "$fails migration-files case(s) failed"; exit 1; }
echo "migration-files: all cases pass"

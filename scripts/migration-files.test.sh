#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/check-migrations.mjs"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/home"

export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=files GIT_AUTHOR_EMAIL=files@example.test
export GIT_COMMITTER_NAME=files GIT_COMMITTER_EMAIL=files@example.test

fails=0
pass() { echo "ok: $1"; }
miss() { echo "FAIL: $1 ($2)"; fails=$((fails + 1)); }

run_case() {
  local name=$1 want=$2 frag=$3 out got
  shift 3
  out=$("$@" 2>&1)
  got=$?
  if [ "$got" -ne "$want" ]; then
    miss "$name" "exit $got, wanted $want: $out"
  elif [[ "$out" != *"$frag"* ]]; then
    miss "$name" "no '$frag' in: $out"
  else
    pass "$name"
  fi
}

m="$work/m"
mkdir "$m" && cd "$m" || exit 1
sql() { printf '%s\n' "$2" >"db/migrations/$1.up.sql"; }
drop() { rm "db/migrations/$1.up.sql"; }
rename() { mv "db/migrations/$1.up.sql" "db/migrations/$2.up.sql"; }
migrations() { node "$script" "$@"; }
write() { migrations --write || echo "setup: --write failed" >&2; }
save() { git add -A && git commit -q -m "$1" && git rev-parse HEAD; }
at() { git checkout -q -f --detach "$1" && git clean -fdq; }
develop_is() { git update-ref refs/remotes/origin/develop "$1"; }
main_is() { git update-ref refs/remotes/origin/main "$1"; }

git init -q -b work .
echo '* text=auto eol=lf' >.gitattributes
mkdir -p db/migrations
sql 000001_a "select 1;"; sql 000002_b "select 2;"
no_list=$(save "no list")
write
two=$(save two)
sql 000003_c "select 3;"
write
three=$(save three)
main_is "$two"
develop_is "$three"

run_case "the folder matches the list" 0 "3 files match" migrations
sql 000005_e "select 5;"; write
run_case "a number above the base's highest passes" 0 "follow origin/develop" migrations --base origin/develop
at "$three"; sql 000003_x "select 9;"; write
run_case "the base's highest number is refused, with the file and the number" 1 "000003_x.up.sql is numbered at or below 3," migrations --base origin/develop
run_case "a number used twice is refused with no base" 1 "000003_x.up.sql has the number of 000003_c.up.sql" migrations
at "$three"; drop 000002_b; sed -i '/000002_b/d' db/migrations.sum
develop_is "$(save gap)"
sql 000002_late "select 2;"; write
run_case "a number below the base's highest is refused" 1 "000002_late.up.sql is numbered at or below 3," migrations --base origin/develop
develop_is "$three"

at "$three"; sql 000002_b "select 22;"; write
run_case "a changed merged migration is refused, as --write leaves its line" 1 "000002_b.up.sql is not what db/migrations.sum says" migrations
id=$(git hash-object db/migrations/000002_b.up.sql)
sed -i "s/^.*  000002_b/$id  000002_b/" db/migrations.sum
run_case "a changed merged migration is refused when its line is changed by hand" 1 "000002_b.up.sql changed after it merged" migrations --base origin/develop
at "$three"; rename 000002_b 000004_b; write
run_case "a renamed merged migration is refused" 1 "000002_b.up.sql is merged, and is not here" migrations --base origin/develop
at "$three"; drop 000003_c; write
run_case "a deleted merged migration is refused, as --write leaves its line" 1 "names 000003_c.up.sql, which is not in" migrations
sed -i '/000003_c/d' db/migrations.sum
run_case "a deleted merged migration is refused when its line is deleted by hand" 1 "000003_c.up.sql is merged, and is not here" migrations --base origin/develop
at "$three"; rename 000002_b 000002_x; rename 000002_x 000002_B
run_case "a merged migration renamed in capitals is refused" 1 "in small letters" migrations --base origin/develop
drop 000002_B

at "$three"; sql 000004_d "select 4;"
run_case "a file with no line is refused" 1 "000004_d.up.sql is not in db/migrations.sum" migrations
write
sql 000004_d "select 44;"
run_case "a stale line is refused" 1 "000004_d.up.sql is not what db/migrations.sum says" migrations
write
run_case "--write brings the line of the branch's own migration up to date" 0 "4 files match" migrations
rename 000004_d 000005_d; write
run_case "--write follows a rename of the branch's own migration" 0 "4 files match" migrations
drop 000005_d
run_case "a line with no file is refused" 1 "names 000005_d.up.sql, which is not in" migrations
at "$three"; sed -i '1h;1d;$G' db/migrations.sum
run_case "a list out of order is refused" 1 "is there twice or out of order" migrations
at "$three"; sql 000004_d "begin; commit;"; write
run_case "a migration that ends its own transaction is refused" 1 "000004_d.up.sql:1: COMMIT" migrations
at "$three"; sql 000003_c "select 33;"; sed -i '/000003_c/d' db/migrations.sum; write
run_case "--write gives a merged migration with no line the id that develop has" 1 "000003_c.up.sql is not what db/migrations.sum says" migrations
at "$three"; git update-ref -d refs/remotes/origin/develop
sql 000003_c "select 33;"; write
run_case "--write with no origin/develop leaves every listed line alone" 1 "000003_c.up.sql is not what db/migrations.sum says" migrations
run_case "--base with no such ref is red" 1 "cannot read the migrations of origin/develop" migrations --base origin/develop
run_case "--replace with no origin/develop is red" 1 "cannot read the migrations of origin/develop" migrations --replace 3
develop_is "$three"

# Merges topic $2 after topic $1, as a squash or a rebase does, and prints what stopped it.
second_merge() {
  at "$three"
  git merge -q --squash "$1" >/dev/null && git commit -q -m first || { echo "the first did not merge"; return; }
  git merge --squash "$2" >/dev/null 2>&1 && { echo "nothing"; return; }
  git diff --name-only --diff-filter=U | paste -sd' ' -
}
topic() {
  at "$1"; shift
  "$@"
  write
  save topic
}
expect_stop() {
  if [ "$2" = "$3" ]; then pass "$1"; else miss "$1" "stopped on '$2', wanted '$3'"; fi
}
d=$(topic "$three" sql 000004_d "select 4;")
same=$(topic "$three" sql 000004_e "select 5;")
other=$(topic "$three" sql 000005_e "select 5;")
expect_stop "two branches that add the same number clash on the list" "$(second_merge "$d" "$same")" db/migrations.sum
expect_stop "two branches that add different numbers clash on the list" "$(second_merge "$d" "$other")" db/migrations.sum
second_merge "$d" "$same" >/dev/null
develop_is HEAD
run_case "a list with both sides of a merge is refused" 1 "keep the lines of both sides, take out git's markers" migrations --write
sed -i '/^[<=>]/d' db/migrations.sum; rename 000004_e 000005_e; write
run_case "the second passes once it has the next number" 0 "5 files match" migrations --base origin/develop
sql 000005_e "select 55;"
echo "$(git hash-object db/migrations/000005_e.up.sql)  000005_e.up.sql" >>db/migrations.sum; write
run_case "--write keeps one line for a file of the branch's own that is listed twice" 0 "5 files match" migrations --base origin/develop
develop_is "$three"
at "$d"; sql 000004_d "select 44;"; write
changed=$(save changed)
expect_stop "a branch cut from another that changes its migration clashes once that one merged" \
  "$(second_merge "$d" "$changed")" "db/migrations.sum db/migrations/000004_d.up.sql"
at "$d"; rename 000004_d 000004_e; sql 000004_e "select 'e';"; write
swapped=$(save swapped)
expect_stop "a branch cut from another that swaps its migration clashes on the list alone" "$(second_merge "$d" "$swapped")" db/migrations.sum

at "$three"; git checkout -q -b note; echo note >note.txt; note=$(save note)
at "$three"; git merge -q --no-ff -m merge "$note"
develop_is "$d"
run_case "a pull request's merge commit passes against the base it was made on, once another migration merged" 0 "3 files match" migrations --base HEAD^1
develop_is "$three"
at "$three"; sql 000003_c "select 33;"
sed -i "s/^.*  000003_c/$(git hash-object db/migrations/000003_c.up.sql)  000003_c/" db/migrations.sum
save edited >/dev/null
run_case "a changed merged migration is refused against the branch's own start on develop" 1 "000003_c.up.sql changed after it merged" migrations --base "$(git merge-base origin/develop HEAD)"

mark() { migrations --replace "$1" >/dev/null || echo "setup: --replace $1 failed" >&2; }
correct() { mark 3; sql 000003_c "select 33;"; }
at "$three"; mark 000003
run_case "a mark on a migration that has not changed is refused" 1 "000003_c.up.sql is replaced, and it has not changed" migrations
sql 000003_c "select 33;"; write
run_case "one replaced migration passes" 0 "3 files match" migrations --base origin/develop
sql 000003_c "select 333;"; write; sql 000004_d "select 4;"; write
run_case "a replaced migration, corrected again, passes with a new one above it" 0 "4 files match" migrations --base origin/develop
fixed=$(save fixed)
run_case "a branch that first reaches main may hold a replaced migration" 0 "4 files match" migrations --base origin/main
second_merge "$d" "$(topic "$three" correct)" >/dev/null
develop_is HEAD
sed -i '/^[<=>]/d' db/migrations.sum
both=$(grep -c '  000003_c' db/migrations.sum); write
expect_stop "a correction that meets a migration merged above it lists the corrected file twice" "$both" 2
run_case "--write then keeps the line with the mark" 0 "4 files match" migrations --base origin/develop
develop_is "$three"; at "$fixed"
main_is "$three"
run_case "a replaced migration that main has is refused" 1 "000003_c.up.sql is on main" migrations --base origin/develop
run_case "--replace refuses a migration that main has" 1 "000003_c.up.sql is on main" migrations --replace 3
git update-ref -d refs/remotes/origin/main
run_case "a replaced migration with no origin/main is red" 1 "cannot read the migrations of origin/main" migrations --base origin/develop
run_case "--replace with no origin/main is red" 1 "cannot read the migrations of origin/main" migrations --replace 3
main_is "$two"
run_case "--replace refuses a number that develop does not have" 1 "develop holds no migration 4" migrations --replace 4
sed -i "s/replaces .*/replaces $(git rev-parse HEAD:db/migrations/000001_a.up.sql)/" db/migrations.sum
run_case "a mark with the wrong old id is refused" 1 "000003_c.up.sql changed after it merged" migrations --base origin/develop

at "$fixed"; develop_is "$fixed"
sql 000003_c "select 3333;"; write
run_case "the mark of a replacement that merged frees no other change" 1 "000003_c.up.sql is not what db/migrations.sum says" migrations
sed -i "s/^.*  000003_c/$(git hash-object db/migrations/000003_c.up.sql)  000003_c/" db/migrations.sum
run_case "nor with its line changed by hand" 1 "000003_c.up.sql changed after it merged" migrations --base origin/develop
git checkout -q db/migrations.sum; mark 3
run_case "the same number may be replaced a second time" 0 "4 files match" migrations --base origin/develop
at "$fixed"
sed -i "1i $(git rev-parse "$three:db/migrations/000003_c.up.sql")  000003_c.up.sql" db/migrations.sum; write
run_case "--write keeps the line of a merged correction, not the one before it" 0 "4 files match" migrations --base origin/develop
old=1111111111111111111111111111111111111111
sed -i "/000002_b/s/$/  replaces $old/" db/migrations.sum
run_case "a new mark on a merged migration that did not change is refused" 1 "000002_b.up.sql is replaced, and it is as it merged" migrations --base origin/develop
git checkout -q db/migrations.sum; sql 000005_e "select 5;"; write
sed -i "/000005_e/s/$/  replaces $old/" db/migrations.sum
run_case "a mark on a new migration is refused" 1 "000005_e.up.sql is replaced, and develop does not have it" migrations --base origin/develop
write
run_case "--write takes a mark off a new migration" 0 "5 files match" migrations --base origin/develop
at "$fixed"; mark 3; sql 000003_c "select 3333;"
run_case "--replace says which migrations merged above" 0 "Merged above it: 4." migrations --replace 3
mark 4; sql 000004_d "select 44;"; write
run_case "two replaced migrations are refused" 1 "Only one can have failed" migrations --base origin/develop
develop_is "$three"

at "$three"
run_case "a base with no list passes" 0 "3 files match" migrations --base "$no_list"
zeros=0000000000000000000000000000000000000000
run_case "a branch's first push is compared with main" 0 "follow origin/main" migrations --base "$zeros"
at "$two"; main_is "$three"
run_case "a branch's first push must hold what main has" 1 "000003_c.up.sql is merged, and is not here" migrations --base "$zeros"
main_is "$two"
empty=$(git commit-tree -m empty "$(git mktree </dev/null)")
run_case "a base with no migration is red" 1 "holds no migration" migrations --base "$empty"
at "$three"; sed -i 's/$/\r/' db/migrations.sum db/migrations/*
run_case "a checkout with Windows line endings passes" 0 "3 files match" migrations --base origin/develop
sql 000004_d $'select 4;\r'; write
at_crlf=$(git hash-object --no-filters db/migrations.sum)
sed -i 's/\r$//' db/migrations/*; write
expect_stop "--write gives the same list for both line endings" "$(git hash-object --no-filters db/migrations.sum)" "$at_crlf"
at "$three"; printf 'select 4;\r\n' >db/migrations/000004_d.up.sql; write
git update-index --add --cacheinfo "100644,$(git hash-object -w --no-filters db/migrations/000004_d.up.sql),db/migrations/000004_d.up.sql"
run_case "a migration in git with Windows line endings is refused" 1 "000004_d.up.sql is in git with Windows line endings" migrations
git add --renormalize db/migrations
run_case "and passes once git holds it with its own" 0 "4 files match" migrations
run_case "--base with no ref is usage" 2 "usage" migrations --base ""
run_case "--replace with no number is usage" 2 "usage" migrations --replace x

ci=$(tr -d '\r' <"$here/../.github/workflows/ci.yml")
ci_job() { awk -v j="  $1:" '$0 == j {on=1; next} on && /^  [^ ]/ {on=0} on' <<<"$ci"; }
job=$(ci_job migration-changes)
holds() { grep -qxF -- "$2" <<<"$1" && echo 0 || echo 1; }
expect_ci() { if [ "$2" -eq 0 ]; then pass "ci.yml: $1"; else miss "ci.yml: $1" "not so"; fi; }
expect_ci "the check tests itself" "$(holds "$job" '          node scripts/check-migrations.mjs --self-test')"
expect_ci "the check runs against the base" "$(holds "$job" '          node scripts/check-migrations.mjs --base "$BASE"')"
expect_ci "the base is the one the merge commit was made on, or the commit before the push" \
  "$(holds "$job" "          BASE: \${{ github.event_name == 'pull_request' && 'HEAD^1' || github.event.before }}")"
expect_ci "a pull request is held to its own start on develop too, whatever its target" \
  "$(holds "$job" '          [ "$GITHUB_EVENT_NAME" != pull_request ] || node scripts/check-migrations.mjs --base "$(git merge-base origin/develop HEAD)"')"
expect_ci "the job has no condition of its own and cannot pass on a failure" "$(! grep -qE '^    if:|continue-on-error' <<<"$job"; echo $?)"
expect_ci "only the list of added migrations has a condition" "$([ "$(grep -c '^        if:' <<<"$job")" -eq 1 ]; echo $?)"
for deploy in deploy-staging deploy-prod; do
  expect_ci "$deploy waits for it" "$(ci_job "$deploy" | grep -qE '^    needs: \[.*\bmigration-changes\b'; echo $?)"
done

[ "$fails" -eq 0 ] || { echo "$fails migration-files case(s) failed"; exit 1; }
echo "migration-files: all cases pass"

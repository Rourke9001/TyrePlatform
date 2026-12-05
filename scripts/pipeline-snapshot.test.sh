#!/usr/bin/env bash
# Cases for scripts/pipeline-snapshot.sh (TYRE-498): the five values a wake
# compares, on an isolated git fixture, then the refusals and make's handling
# of PLAN.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/pipeline-snapshot.sh"
work=$(cd "$(mktemp -d)" && pwd)
trap 'rm -rf "$work"' EXIT
fails=0
usage="usage: make pipeline-snapshot PLAN=<plan path>"
empty="0:e3b0c44298fc"

fail() { echo "FAIL: $1"; fails=$((fails + 1)); }
pass() { echo "PASS: $1"; }

# The script and git run under an isolated HOME, so a developer's global
# excludes cannot hide a file (TYRE-498).
iso_home="$work/home"
mkdir -p "$iso_home"
iso() { HOME="$iso_home" XDG_CONFIG_HOME="$iso_home" GIT_CONFIG_NOSYSTEM=1 "$@"; }
repo="$work/repo"
mkdir -p "$repo/plans/a b"
git_r() { iso git -C "$repo" "$@"; }
iso git init -q "$repo"
git_r config user.name t
git_r config user.email t@example.com
git_r config commit.gpgsign false
git_r config core.autocrlf false
printf '.superpowers/\nplans/\n' >"$repo/.gitignore"
echo base >"$repo/f.txt"
git_r add .gitignore f.txt
git_r commit -q -m init

plan="$repo/plans/p.md"
snap() { (cd "$repo" && iso bash "$script" "$@"); }
field() { local f=$1; shift; tr ' ' '\n' <<<"$*" | sed -n "s/^$f=//p"; }

line=$(snap "$plan"); rc=$?
head=$(git_r rev-parse HEAD)
if [ "$rc" -eq 0 ] && [ "$line" = "plan=absent head=$head tree=$empty numstat=$empty ledger=absent" ]; then
  pass "nothing yet"; else fail "nothing yet: rc=$rc $line"; fi

echo x >"$plan"; touch -d 2026-01-02T03:04:05Z "$plan"
line=$(snap "$plan")
if [ "$(field plan "$line")" = 2026-01-02T03:04:05.000000000Z ] && [ "$(field tree "$line")" = "$empty" ]; then
  pass "plan time"; else fail "plan time: $line"; fi

a=$(snap "$plan"); b=$(snap "$plan")
if [ "$a" = "$b" ]; then pass "quiet"; else fail "quiet: $a / $b"; fi

echo one >>"$repo/f.txt"
e1=$(snap "$plan")
if [[ "$(field tree "$e1")" == 1:* && "$(field numstat "$e1")" == 1:* \
  && "$(field tree "$e1")" != "$empty" && "$(field numstat "$e1")" != "$empty" ]]; then
  pass "edit moves tree and numstat"; else fail "edit moves tree and numstat: $e1"; fi

echo two >>"$repo/f.txt"
e2=$(snap "$plan")
if [ "$(field tree "$e2")" = "$(field tree "$e1")" ] && [ "$(field numstat "$e2")" != "$(field numstat "$e1")" ]; then
  pass "second edit moves numstat only"; else fail "second edit moves numstat only: $e2"; fi

git_r commit -q -am edit
line=$(snap "$plan")
if [ "$(field head "$line")" = "$(git_r rev-parse HEAD)" ] && [ "$(field head "$line")" != "$head" ] \
  && [ "$(field tree "$line")" = "$empty" ]; then
  pass "commit moves head"; else fail "commit moves head: $line"; fi

echo u >"$repo/untracked.txt"
line=$(snap "$plan")
if [[ "$(field tree "$line")" == 1:* ]] && [ "$(field numstat "$line")" = "$empty" ]; then
  pass "untracked file moves tree only"; else fail "untracked file moves tree only: $line"; fi
rm "$repo/untracked.txt"

mkdir -p "$repo/.superpowers/sdd/a" "$repo/.superpowers/sdd/b" "$repo/.superpowers/sdd/c"
printf 'ledger for p.md\n' >"$repo/.superpowers/sdd/a/progress.md"
touch -d 2026-02-01T00:00:00Z "$repo/.superpowers/sdd/a/progress.md"
line=$(snap "$plan")
if [ "$(field ledger "$line")" = 2026-02-01T00:00:00.000000000Z ]; then pass "ledger first line"; else fail "ledger first line: $line"; fi

printf 'other\nmentions p.md\n' >"$repo/.superpowers/sdd/b/progress.md"
touch -d 2026-03-01T00:00:00Z "$repo/.superpowers/sdd/b/progress.md"
line=$(snap "$plan")
if [ "$(field ledger "$line")" = 2026-02-01T00:00:00.000000000Z ]; then pass "ledger not first line"; else fail "ledger not first line: $line"; fi

printf 'p.md again\n' >"$repo/.superpowers/sdd/c/progress.md"
touch -d 2026-04-01T00:00:00Z "$repo/.superpowers/sdd/c/progress.md"
line=$(snap "$plan")
l1=$(field ledger "$line")
touch -d 2026-05-01T00:00:00Z "$repo/.superpowers/sdd/a/progress.md"
line=$(snap "$plan")
l2=$(field ledger "$line")
if [ "$l1" = 2026-04-01T00:00:00.000000000Z ] && [ "$l2" = 2026-05-01T00:00:00.000000000Z ]; then
  pass "newest ledger"; else fail "newest ledger: $l1 / $l2"; fi

echo y >"$repo/plans/a b/q.md"; touch -d 2026-06-07T08:09:10Z "$repo/plans/a b/q.md"
line=$(snap "$repo/plans/a b/q.md")
if [ "$(field plan "$line")" = 2026-06-07T08:09:10.000000000Z ]; then pass "space in plan path"; else fail "space in plan path: $line"; fi

# A corrupt index fails git status and git diff; the fixture's index is put
# back before the next case.
cp "$repo/.git/index" "$work/index"
printf garbage >"$repo/.git/index"
line=$(snap "$plan" 2>"$work/err"); rc=$?
err=$(<"$work/err")
cp "$work/index" "$repo/.git/index"
after=$(snap "$plan")
if [ "$rc" -eq 1 ] && [ -z "$line" ] && [[ "$err" == *fatal:* ]] && [[ "$after" == plan=* ]]; then
  pass "a git failure prints no line"; else fail "a git failure prints no line: rc=$rc out=$line err=$err after=$after"; fi

iso git init -q "$work/unborn"
line=$(cd "$work/unborn" && iso bash "$script" x 2>"$work/err"); rc=$?
err=$(<"$work/err")
if [ "$rc" -eq 1 ] && [ -z "$line" ] && [[ "$err" == *fatal:* ]]; then
  pass "an unborn HEAD prints no line"; else fail "an unborn HEAD prints no line: rc=$rc out=$line err=$err"; fi

refused() {
  local label=$1 err code; shift
  err=$(cd "$repo" && iso bash "$script" "$@" 2>&1 >/dev/null); code=$?
  if [ "$code" -ne 2 ] || [ "$err" != "$usage" ]; then fail "refused $label: exit $code: $err"; else pass "refused $label"; fi
}
refused "no argument"
refused "two arguments" a b
refused "an empty argument" ""

mkdir "$work/outside"
err=$(cd "$work/outside" && GIT_CEILING_DIRECTORIES="$work" iso bash "$script" x 2>&1 >/dev/null); code=$?
if [ "$code" -eq 1 ] && [[ "$err" == *"git work tree"* ]]; then pass "refused outside git"; else fail "refused outside git: exit $code: $err"; fi

# Through make, as the lead types it, under the cleared environment.
make_run() {
  env -u LOG -u PLAN -u MAKEFLAGS -u MFLAGS -u MAKELEVEL timeout 10 make -s -C "$here/.." pipeline-snapshot "$@" 2>&1
}
make_refused() {
  local label=$1 out code; shift
  out=$(make_run "$@"); code=$?
  if [ "$code" -eq 0 ] || [[ "$out" != *"$usage"* ]]; then fail "make refused $label: exit $code: $out"; else pass "make refused $label"; fi
}
make_refused "no PLAN"
make_refused "an empty PLAN" PLAN=

# A PLAN the caller's shell exports, with no PLAN= typed, never reaches the
# recipe (TYRE-498).
out=$(env -u LOG -u MAKEFLAGS -u MFLAGS -u MAKELEVEL PLAN=no-such-plan.md timeout 10 make -s -C "$here/.." pipeline-snapshot 2>&1); code=$?
if [ "$code" -eq 0 ] || [[ "$out" != *"$usage"* ]]; then fail "make refused an inherited PLAN: exit $code: $out"; else pass "make refused an inherited PLAN"; fi

make_ok() {
  local label=$1 out code; shift
  out=$(make_run "$@"); code=$?
  if [ "$code" -ne 0 ] || [[ "$out" == *INJECTED* ]] || [[ "$out" != "plan=absent head="* ]] || [ "$(wc -l <<<"$out")" -ne 1 ]; then
    fail "make $label: exit $code: $out"
  else
    pass "make $label"
  fi
}
make_ok "a shell suffix is a path" 'PLAN=x;echo INJECTED'
make_ok "a make function is a path" 'PLAN=x$(shell echo INJECTED >&2)'
make_ok "a missing plan" PLAN=no-such-plan.md

[ "$fails" -eq 0 ] || exit 1
echo "ALL PIPELINE SNAPSHOT CASES PASSED"

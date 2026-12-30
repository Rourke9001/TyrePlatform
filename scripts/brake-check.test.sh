#!/usr/bin/env bash
set -uo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/home"
export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=bc GIT_AUTHOR_EMAIL=bc@example.test
export GIT_COMMITTER_NAME=bc GIT_COMMITTER_EMAIL=bc@example.test
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
fails=0

answers() {
  local label=$1 want=$2 said=$3 out rc
  shift 3
  out=$(bash "$root/scripts/brake-check.sh" "$@" 2>&1)
  rc=$?
  # shellcheck disable=SC2053
  if [ "$rc" -eq "$want" ] && [[ "$out" == $said ]]; then echo "PASS: $label"; else
    echo "FAIL: $label: exit $rc, wanted $want and '$said': $out"
    fails=$((fails + 1))
  fi
}
commit() { git commit -q --no-verify --allow-empty -m "$1" && git rev-parse HEAD; }
report() {
  mkdir -p "$(dirname "$1")"
  printf '# Review\n\n| ID | Severity | Class |\n|---|---|---|\n\n%s\nVERDICT: merge after fixes\n' "$2" >"$1"
}
design() {
  mkdir -p "$(dirname "$1")"
  printf '# Design audit\n\n%s\n' "$2" >"$1"
}

repo="$work/repo"
git init -q -b develop "$repo"
cd "$repo" || exit 1
mkdir -p .githooks scripts
cp "$root/.githooks/pre-commit" .githooks/
cp "$root/scripts/brake-check.sh" scripts/
echo .superpowers/ >.gitignore
git add -A
base=$(commit base)
git update-ref refs/remotes/origin/develop HEAD
git checkout -q -b TYRE-1
before=$(commit before)
reviewed=$(commit reviewed)
sdd=.superpowers/sdd
run=$sdd/2026-01-01-pipeline-TYRE-1
first=$run/review-0.md

(cd "$work" && answers "outside a repository" 128 "fatal: not a git repository*" && exit "$fails") || fails=$((fails + 1))
git init -q "$work/new"
(cd "$work/new" && answers "a branch with no commit yet" 0 "BRAKE: off, no first review*" && exit "$fails") || fails=$((fails + 1))

answers "no run folder at all" 0 "BRAKE: off, no first review*"
mkdir -p "$run"
answers "a run whose first review is missing" 1 "BRAKE: on, *missing or empty*" "$run"
: >"$first"
answers "a run whose first review is empty" 1 "BRAKE: on, *missing or empty*" "$run"
report "$first" ""
answers "a report with no count is no clean review" 1 "BRAKE: on, *must hold one line*holds: none. Have the verifier correct it*" "$run"
answers "a commit cannot tell whose a report with no count is" 0 "BRAKE: off, no first review*"
for line in "SERIOUS: many, TYRE-1 reviewed at $reviewed" "SERIOUS: -1, TYRE-1 reviewed at $reviewed" "SERIOUS: 0, reviewed at $reviewed" \
  "SERIOUS: 0, TYRE-1 reviewed at $reviewed." "SERIOUS: 0, TYRE-1 reviewed at \`${reviewed^^}\`" \
  "SERIOUS: 0, TYRE-1 reviewed at $reviewed"$'\n'"SERIOUS: 9, TYRE-1 reviewed at $reviewed"; do
  report "$first" "$line"
  answers "a line that cannot be read, for a run: ${line//$'\n'/ / }" 1 "BRAKE: on, *must hold one line*Have the verifier correct it*" "$run"
  answers "and for a commit, because it names this branch: ${line//$'\n'/ / }" 1 "BRAKE: on, *must hold one line*Have the verifier correct it*"
done
for line in "SERIOUS: 0" "SERIOUS: 0, TYRE-1 reviewed at HEAD" "SERIOUS: none, reviewed at $base" "SERIOUS: none, reviewed at 0123456789"; do
  report "$first" "$line"
  answers "a line that cannot be read and names no commit of this branch, for a run: $line" 1 "BRAKE: on, *must hold one line*" "$run"
  answers "and for a commit: $line" 0 "BRAKE: off, no first review*"
done

for n in 0 4 04; do
  report "$first" "SERIOUS: $n, TYRE-1 reviewed at $reviewed"
  answers "$n serious findings, for a run" 0 "BRAKE: off, *" "$run"
  answers "$n serious findings, for a commit" 0 "BRAKE: off, *"
done
for n in 5 08 10; do
  report "$first" "SERIOUS: $n, TYRE-1 reviewed at $reviewed"
  answers "$n serious findings, for a run" 1 "BRAKE: on, *serious, and no check of the design of TYRE-1 has followed*run /design-audit TYRE-1 *" "$run"
  answers "$n serious findings, for a commit" 1 "BRAKE: on, *serious, and no check of the design of TYRE-1 has followed*run /design-audit TYRE-1 *"
done
printf 'SERIOUS: 6, TYRE-1 reviewed at %s \r\n' "$reviewed" >"$first"
answers "a report with Windows line ends" 1 "BRAKE: on, *: 6 serious, and no check*"
report "$first" "SERIOUS: 6, TYRE-1 reviewed at ${reviewed:0:8}"
answers "a short name of the commit" 1 "BRAKE: on, *: 6 serious, and no check*"
report "$work/elsewhere/review-0.md" "SERIOUS: 6, TYRE-1 reviewed at $reviewed"
mv "$first" "$work/kept.md"
answers "a run folder outside .superpowers" 1 "BRAKE: on, *elsewhere/review-0.md: 6 serious, and no check*" "$work/elsewhere"
answers "which a commit does not look for" 0 "BRAKE: off, no first review*"
mv "$work/kept.md" "$first"

old=$sdd/2025-01-01-pipeline-TYRE-9
report "$old/review-0.md" "SERIOUS: none, reviewed at $base"
report "$sdd/2027-01-01-pipeline-TYRE-9/review-0.md" "SERIOUS: none, reviewed at $base"
answers "broken reports of other branches do not hide this one's" 1 "BRAKE: on, */2026-*: 6 serious, and no check*"
rm -r "$sdd/2027-01-01-pipeline-TYRE-9"
report "$first" "SERIOUS: 0, TYRE-1 reviewed at $reviewed"
answers "nor stop a run whose own report is clean" 0 "BRAKE: off, *: 0 serious" "$run"
: >"$old/review-0.md"
chmod 000 "$old/review-0.md"
answers "a report that cannot be opened" 0 "BRAKE: off, *: 0 serious"
rm -f "$old/review-0.md"
chmod 000 "$old"
answers "a folder that cannot be opened" 0 "BRAKE: off, *: 0 serious"
report "$first" "SERIOUS: 6, TYRE-1 reviewed at $reviewed"
answers "nor does it hide a report beside it" 1 "BRAKE: on, *: 6 serious, and no check*"
chmod 700 "$old"

mv "$first" "$run/review-1.md"
answers "a later review does not put the brake on" 0 "BRAKE: off, no first review*"
mkdir "$run/part"
mv "$run/review-1.md" "$run/part/review-0.md"
answers "the review of a shared part does" 1 "BRAKE: on, */part/review-0.md: 6 serious, and no check*"
report "$first" "SERIOUS: 0, TYRE-1 reviewed at $reviewed"
answers "a clean review beside it does not hide it" 1 "BRAKE: on, */part/review-0.md: 6 serious, and no check*" "$run"
rm -r "$run/part"

git checkout -q -b TYRE-2 "$base"
other=$(commit other)
git checkout -q TYRE-1
report "$first" "SERIOUS: 9, TYRE-1 reviewed at $other"
answers "another branch's review, for a commit" 0 "BRAKE: off, no first review*"
answers "another branch's review, for a run" 1 "BRAKE: on, *not a commit of this branch*" "$run"
report "$first" "SERIOUS: 9, TYRE-1 reviewed at 0123456789012345678901234567890123456789"
answers "a commit that is not here, for a run" 1 "BRAKE: on, *not a commit of this branch. If the branch was rewritten, have the verifier name the commit that now holds the reviewed work." "$run"
report "$first" "SERIOUS: 9, TYRE-1 reviewed at $base"
answers "a review of what develop already has" 0 "BRAKE: off, no first review*"

report "$first" "SERIOUS: 9, TYRE-1 reviewed at $reviewed"
git worktree add -q --detach "$work/tree" HEAD
(cd "$work/tree" && answers "a worktree reads the reports of the main checkout" 1 "BRAKE: on, *: 9 serious, and no check*" && exit "$fails") || fails=$((fails + 1))
report "$first" "SERIOUS: 0, TYRE-1 reviewed at $reviewed"
report "$work/tree/$sdd/2026-01-01-TYRE-1/review-0.md" "SERIOUS: 7, TYRE-1 reviewed at $reviewed"
(cd "$work/tree" && answers "and its own" 1 "BRAKE: on, *: 7 serious, and no check*" && exit "$fails") || fails=$((fails + 1))
report "$first" "SERIOUS: 9, TYRE-1 reviewed at $reviewed"
git update-ref -d refs/remotes/origin/develop
answers "without origin/develop it still holds" 1 "BRAKE: on, *: 9 serious, and no check*"
git update-ref refs/remotes/origin/develop "$base"

git config core.hooksPath .githooks
if out=$(git commit --allow-empty -m patch 2>&1) || [[ "$out" != *"pre-commit: refused. BRAKE: on, "*"/design-audit"* ]] || [ "$(git rev-parse HEAD)" != "$reviewed" ]; then
  echo "FAIL: a commit goes through while the brake is on: $out"; fails=$((fails + 1)); else echo "PASS: a commit is refused while the brake is on"; fi
if out=$(cd "$work/tree" && git commit --allow-empty -m patch 2>&1) || [[ "$out" != *"pre-commit: refused. BRAKE: on, "* ]]; then
  echo "FAIL: a commit goes through in a worktree: $out"; fails=$((fails + 1)); else echo "PASS: a commit is refused in a worktree too"; fi

git checkout -q -b TYRE-3 "$reviewed"
ahead=$(commit ahead)
git checkout -q TYRE-1
audit=$sdd/2026-01-02-design-audit-saving/report.md
design "$audit" ""
answers "a design report that is not finished" 1 "BRAKE: on, *The review loop."
for line in "DESIGN: TYRE-1 checked at <sha>" "DESIGN: TYRE-1 checked at $before" "DESIGN: TYRE-1 checked at $other" "DESIGN: TYRE-1 checked at $ahead" \
  "DESIGN: TYRE-1, TYRE-3 checked at $reviewed" "DESIGN: TYRE-1 and TYRE-3 checked at $reviewed" "DESIGN: TYRE-1 checked at \`$reviewed\`" \
  "DESIGN: TYRE-1 checked at $reviewed."; do
  design "$audit" "$line"
  answers "a design line that does not count is named: $line" 1 "BRAKE: on, *These lines do not count*$audit:$line*"
done
for line in "DESIGN: TYRE-2 checked at $reviewed" "DESIGN: TYRE-12 checked at $reviewed" "DESIGN: the lock checked at $reviewed"; do
  design "$audit" "$line"
  answers "a design line that does not name the ticket: $line" 1 "BRAKE: on, *The review loop."
done
design "$audit" ""
design "$run/brief.md" "DESIGN: TYRE-1 checked at $reviewed"
answers "the line in a file that is no design report" 1 "BRAKE: on, *"
design "$audit" "DESIGN: TYRE-1 checked at $reviewed"
answers "a design report at the reviewed commit lets go" 0 "BRAKE: off, *the design was checked since" "$run"
design "$audit" "DESIGN: TYRE-3 TYRE-1 checked at $reviewed"
answers "so does one for a bundle" 0 "BRAKE: off, *the design was checked since"
report "$first" "SERIOUS: 9, TYRE-1 TYRE-3 reviewed at $reviewed"
answers "a bundle's review, whose design report names every ticket of it" 0 "BRAKE: off, *the design was checked since" "$run"
for key in TYRE-1 TYRE-3; do
  design "$audit" "DESIGN: $key checked at $reviewed"
  answers "a bundle's review, whose design report has only $key" 1 "BRAKE: on, *the design of TYRE-1 TYRE-3 has followed*These lines do not count*"
done
report "$first" "SERIOUS: 9, TYRE-1 reviewed at $reviewed"
for name in design-audit-a design-audit-z; do
  design "$run/$name.md" "DESIGN: TYRE-1 checked at $before"
done
design "$audit" "DESIGN: TYRE-1 checked at $before"
for name in design-audit-a design-audit-z; do
  design "$run/$name.md" "DESIGN: TYRE-1 checked at $reviewed"
  answers "one design report of three that counts, $name" 0 "BRAKE: off, *the design was checked since"
  design "$run/$name.md" "DESIGN: TYRE-1 checked at $before"
done
rm "$run"/design-audit-?.md
rm "$audit"
design "$run/design-audit-saving.md" "DESIGN: TYRE-1 checked at $reviewed"
answers "so does one in the run folder" 0 "BRAKE: off, *the design was checked since"
if out=$(git commit --allow-empty -m patch 2>&1) && [[ "$out" != *BRAKE* ]] && [ "$(git rev-parse HEAD^)" = "$reviewed" ]; then
  echo "PASS: a commit then goes through, with no word from the hook"; else echo "FAIL: a commit after the check: $out"; fails=$((fails + 1)); fi
later=$(git rev-parse HEAD)
answers "the brake stays off for the patches that follow" 0 "BRAKE: off, *the design was checked since"
design "$run/design-audit-saving.md" "DESIGN: TYRE-1 checked at $later"
answers "a design report at a later commit lets go" 0 "BRAKE: off, *the design was checked since"
report "$run/part/review-0.md" "SERIOUS: 5, TYRE-1 reviewed at $(commit more)"
answers "an old design report does not settle a newer review" 1 "BRAKE: on, */part/review-0.md: 5 serious, and no check*"
answers "two folders" 2 "usage: *" "$run" "$run"

if [ "$fails" -ne 0 ]; then
  echo "$fails CASE(S) FAILED"
  exit 1
fi
echo "ALL BRAKE CASES PASSED"

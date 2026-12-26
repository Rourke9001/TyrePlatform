#!/usr/bin/env bash
set -uo pipefail
script=$(cd "$(dirname "$0")" && pwd)/visual-check.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/home"
export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=vc GIT_AUTHOR_EMAIL=vc@example.test
export GIT_COMMITTER_NAME=vc GIT_COMMITTER_EMAIL=vc@example.test
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
fails=0

answers() {
  local label=$1 want=$2 last=$3 out rc
  shift 3
  out=$(bash "$script" "$@" 2>&1)
  rc=$?
  # shellcheck disable=SC2053
  if [ "$rc" -eq "$want" ] && [[ "$(tail -n 1 <<<"$out")" == $last ]]; then echo "PASS: $label"; else
    echo "FAIL: $label: exit $rc, wanted $want and '$last': $out"
    fails=$((fails + 1))
  fi
}
put() {
  local file
  for file in "$@"; do
    mkdir -p "$(dirname "$file")"
    echo "$RANDOM$RANDOM$RANDOM" >>"$file"
  done
}
save() {
  put "$@"
  git add -A
  git commit -qm "$*"
}

repo="$work/repo"
git init -q -b develop "$repo"
cd "$repo" || exit 1
printf '.superpowers/\nweb/dist/\n' >.gitignore
save README.md web/src/App.tsx web/src/ui/Button.css web/src/ui/Button.test.tsx web/package-lock.json \
  api/internal/httpapi/units.go db/migrations/000001_a.up.sql db/migrations/000001_a.down.sql db/routines/a.sql Makefile
git update-ref refs/remotes/origin/develop HEAD
git checkout -q -b TYRE-1

seen=(web/src/App.tsx web/src/ui/Button.css web/src/domain/vocabulary.ts web/index.html web/public/icons/a.png web/package-lock.json
  web/staticwebapp.config.json web/new-kind.of-file 'web/src/a name.tsx' web/src/é.tsx
  api/internal/httpapi/units.go api/internal/httpapi/refusal_codes.json api/internal/auth/auth.go
  db/migrations/000001_a.up.sql db/migrations/000002_b.up.sql db/routines/a.sql db/routines/b.sql)
unseen=(README.md docs/a.md web/CLAUDE.md web/src/ui/Button.test.tsx web/src/time/a.test.ts web/e2e/a.spec.ts web/lint/a.js
  web/src/test/setup.ts web/eslint.config.js web/tsconfig.json web/playwright.config.ts web/bundle-budget.json web/dist/a.js
  api/internal/httpapi/units_test.go api/internal/store/store.go db/seeds/a.py db/tests/a.sql db/migrations/000001_a.down.sql Makefile scripts/a.sh)
lists() {
  local label=$1 out
  shift
  out=$(bash "$script" "$@" | sort)
  if [ "$out" = "$(printf '%s\n' "${seen[@]}" "VISUAL: needed, ${#seen[@]} files" | sort)" ]; then echo "PASS: $label"; else
    echo "FAIL: $label: $out"
    fails=$((fails + 1))
  fi
}
put "${unseen[@]}"
answers "documents, tests, tooling, seeds and scripts need no look" 0 "VISUAL: not needed" needed
put "${seen[@]}"
lists "every file that somebody can see is listed, and no other" needed
git add -A && git commit -qm all
lists "the same files are listed once they are committed" needed origin/develop HEAD
git checkout -q -B TYRE-1 origin/develop

git rm -q web/src/App.tsx
answers "a screen file taken away needs a look" 0 "VISUAL: needed, 1 files" needed
git reset -q HEAD . && git checkout -q -- .
git mv web/src/App.tsx web/src/App.test.tsx
answers "a screen file that becomes a test needs a look" 0 "VISUAL: needed, 1 files" needed
git reset -q HEAD . && git checkout -q -- . && rm web/src/App.test.tsx

save web/src/App.tsx
round=$(git rev-parse HEAD)
save README.md
answers "FROM leaves out what came before the round" 0 "VISUAL: not needed" needed "$round"
answers "a base that is not there is an error" 2 "*there is no commit nowhere here" needed nowhere
answers "too many arguments are an error" 2 "usage: *" needed a b c
answers "another word is an error" 2 "usage: *" look
git checkout -q --orphan alone && git commit -qm alone
answers "needed: no merge base is an error" 2 "*no merge base*" needed
answers "gate: no merge base is an error" 2 "*no merge base*" gate
git checkout -q TYRE-1

run="$repo/.superpowers/sdd/run"
shots() {
  mkdir -p "$run/visual-0"
  local side theme picture pictures=''
  for side in before after; do
    for theme in light dark; do
      picture="$side-fleet-phone-$theme.png"
      echo png >"$run/visual-0/$picture"
      pictures+="${pictures:+,}{\"file\":\"$picture\",\"side\":\"$side\",\"name\":\"fleet\",\"width\":390,\"theme\":\"$theme\",\"new\":false}"
    done
  done
  printf '{"before":"%s","after":"%s","pictures":[%s]}' "$(git rev-parse origin/develop)" "$1" "$pictures" >"$run/visual-0/shots.json"
  printf 'after-fleet-phone-light.png: nothing\nafter-fleet-phone-dark.png: nothing\n\nVISUAL: findings 0, looked at %s\n' "$1" >"$run/visual-0.md"
}
look() { shots "$(git rev-parse HEAD)"; }
edit() { jq "$1" "$run/visual-0/shots.json" >"$work/shots.json" && mv "$work/shots.json" "$run/visual-0/shots.json"; }

answers "no look is refused" 1 "VISUAL: refused, 1 screen files changed and nobody looked*" gate
answers "no look in the folder is refused" 1 "VISUAL: refused, *nobody looked*" gate "$run"
look
answers "a good look passes" 0 "VISUAL: ok, *visual-0.md" gate "$run"
answers "a good look is found with no folder" 0 "VISUAL: ok, *visual-0.md" gate
git worktree add -q --detach "$work/other"
(cd "$work/other" && bash "$script" gate >"$work/out") && [[ "$(cat "$work/out")" == "VISUAL: ok, "* ]] && echo "PASS: another worktree finds it in the main checkout" ||
  { echo "FAIL: another worktree: $(cat "$work/out")"; fails=$((fails + 1)); }
put web/src/App.tsx
answers "the gate judges the commit, not the checkout" 0 "VISUAL: ok, *" gate "$run"
git checkout -q -- web

rm "$run/visual-0.md"
answers "no report is refused" 1 "*its report visual-0.md is missing" gate "$run"
look && sed -i '$d' "$run/visual-0.md"
answers "a report with no last line is refused" 1 "*the last line of visual-0.md is not*" gate "$run"
look && sed -i "\$s/[0-9a-f]\{40\}/$(git rev-parse HEAD~1)/" "$run/visual-0.md"
answers "a report for another commit is refused" 1 "*the last line of visual-0.md is not*" gate "$run"
look && rm "$run/visual-0/before-fleet-phone-dark.png"
answers "a picture that is not there is refused" 1 "*before-fleet-phone-dark.png is missing or empty" gate "$run"
look && : >"$run/visual-0/after-fleet-phone-dark.png"
answers "an empty picture is refused" 1 "*after-fleet-phone-dark.png is missing or empty" gate "$run"
look && sed -i '/dark/d' "$run/visual-0.md"
answers "a picture that the report does not name is refused" 1 "*visual-0.md does not name after-fleet-phone-dark.png" gate "$run"
look && edit '.pictures |= map(select(.side == "after"))'
answers "a look with no before side is refused" 1 "*has no picture of the before side" gate "$run"
edit '.pictures |= map(.new = true)'
answers "a new screen needs no before side" 0 "VISUAL: ok, *" gate "$run"
look && edit '.pictures |= map(select(.side == "before"))'
answers "a look with no after side is refused" 1 "*it has no picture of the after side" gate "$run"
look && edit 'del(.after)'
answers "a look that never ran the after side is refused" 1 "*SIDE=after was not run" gate "$run"
look && echo '{' >"$run/visual-0/shots.json"
answers "facts that cannot be read are refused" 1 "*shots.json cannot be read" gate "$run"
shots 0123456789012345678901234567890123456789
answers "a commit that is not here is refused" 1 "*which is not in this checkout" gate "$run"

look
git commit -q --amend -m "other words"
answers "an amend that changes no screen passes" 0 "VISUAL: ok, *" gate "$run"
save docs/a.md web/src/ui/Button.test.tsx
answers "a later commit that changes no screen passes" 0 "VISUAL: ok, *" gate "$run"
git checkout -q develop
save docs/b.md
git update-ref refs/remotes/origin/develop HEAD
git checkout -q TYRE-1
git rebase -q develop
answers "a rebase that changes no screen passes" 0 "VISUAL: ok, *" gate "$run"
git checkout -q develop
save web/src/ui/Button.css
git update-ref refs/remotes/origin/develop HEAD
git checkout -q TYRE-1
git merge -q --no-edit develop
answers "a merge that brings a screen change is refused" 1 "*web/src/ui/Button.css changed after the look*" gate "$run"
look
answers "a new look at the merge passes" 0 "VISUAL: ok, *" gate "$run"
save web/src/App.tsx
answers "a screen change after the look is refused" 1 "*web/src/App.tsx changed after the look*" gate "$run"
answers "the commit to judge can be named" 0 "VISUAL: ok, *" gate "$run" HEAD~1
answers "a commit to judge that is not there is an error" 2 "*there is no commit*" gate "$run" 0123456789012345678901234567890123456789
cp -r "$run/visual-0" "$run/visual-1" && cp "$run/visual-0.md" "$run/visual-1.md"
look
answers "one good look among several is enough" 0 "VISUAL: ok, *visual-0.md" gate "$run"

git checkout -q -b TYRE-2 origin/develop
save README.md
answers "a change on no screen needs no look" 0 "VISUAL: ok, nothing that somebody sees changed" gate

if [ "$fails" -ne 0 ]; then
  echo "$fails VISUAL CHECK CASE(S) FAILED"
  exit 1
fi
echo "ALL VISUAL CHECK CASES PASSED"

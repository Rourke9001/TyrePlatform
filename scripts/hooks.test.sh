#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fails=0

root=$(cd "$here/.." && pwd)
while IFS= read -r path; do
  mode=$(git -C "$root" ls-files -s -- "$path" | cut -d" " -f1)
  if [ "$mode" = 100755 ]; then echo "PASS: $path is executable in git"; else
    echo "FAIL: $path is mode ${mode:-untracked} in git, not 100755"; fails=$((fails + 1)); fi
done < <(jq -r ".hooks[][].hooks[].command" "$root/.claude/settings.json" | tr -d "\r" | sed -E "s#^\"[$]CLAUDE_PROJECT_DIR\"/##"; echo .githooks/pre-push)

for hook in gh-token-required visual-gate; do
  reg=$(jq -r --arg end "hooks/$hook.sh" '.hooks.PreToolUse[] | select(.matcher == "Bash") | .hooks[]
    | select(.command | endswith($end)) | "\(.type) \(.if) \(.onFailure)"' "$root/.claude/settings.json" | tr -d '\r')
  if [ "$reg" = 'command Bash(gh *) block' ]; then echo "PASS: $hook.sh is registered for gh calls, and refuses when it fails"; else
    echo "FAIL: $hook.sh registration is '$reg'"; fails=$((fails + 1)); fi
done

servers=$(git -C "$root" grep -hoE 'mcp__(claude_ai_)?Atlassian[A-Za-z_]*__' -- .claude | tr -d '\r' | sort -u | xargs)
if [ "$servers" = "mcp__Atlassian__ mcp__claude_ai_Atlassian__" ]; then echo "PASS: .claude names the desktop and the cloud connector, and no other"; else
  echo "FAIL: .claude names these Atlassian connectors: ${servers:-none}"; fails=$((fails + 1)); fi
prefix=mcp__claude_ai_Atlassian__
mcp_allowed() { jq -r '.permissions.allow[] | select(startswith("mcp__"))' "$1" | tr -d '\r' | sed "s/^$prefix//" | LC_ALL=C sort | xargs; }
want_allowed="addOrEditJiraIssueComment createJiraIssue discover executeRead getAccessibleAtlassianResources getConfluenceContent \
getJiraIssue listJiraIssueComments search searchConfluence searchJiraIssuesUsingJql transitionJiraIssue"
got_allowed=$(mcp_allowed "$root/.claude/settings.json")
if [ "$got_allowed" = "$want_allowed" ]; then echo "PASS: settings.json allows these connector tools and no other"; else
  echo "FAIL: settings.json allows these connector tools: $got_allowed"; fails=$((fails + 1)); fi
for rule in mcp__claude_ai_Atlassian 'mcp__*' "${prefix}executeWrite" "${prefix}updateConfluenceContent" mcp__Atlassian__getJiraIssue; do
  jq --arg r "$rule" '.permissions.allow += [$r]' "$root/.claude/settings.json" >"$work/settings.json"
  if [ "$(mcp_allowed "$work/settings.json")" != "$want_allowed" ]; then echo "PASS: the list catches an added $rule"; else
    echo "FAIL: the list misses an added $rule"; fails=$((fails + 1)); fi
done
for agent in plan-red-team verifier visual-checker; do
  tools_line=$(grep -m1 '^tools: ' "$root/.claude/agents/$agent.md" | tr -d '\r')
  lacking=$fails
  for server in mcp__claude_ai_Atlassian__ mcp__Atlassian__; do
    for tool in getJiraIssue listJiraIssueComments searchConfluence getConfluenceContent; do
      if [[ "$tools_line" =~ (^|[ ,])$server$tool(,|$) ]]; then :; else
        echo "FAIL: $agent's tools lack $server$tool"; fails=$((fails + 1)); fi
    done
  done
  [ "$fails" -ne "$lacking" ] || echo "PASS: $agent can read Jira and Confluence under both names"
done
mk_lines() { make -s -n -C "$root" "$@" | tr -d '\r' | sed -E 's/[[:space:]]+$//'; }
want="git config core.hooksPath .githooks"
got=$(mk_lines hooks-install)
if [ "$got" = "$want" ]; then echo "PASS: make hooks-install runs one git config line"; else
  echo "FAIL: make hooks-install printed '$got'"; fails=$((fails + 1)); fi
got=$(mk_lines pipeline T=TYRE-1 | head -n 1)
if [ "$got" = "$want" ]; then echo "PASS: make pipeline installs the hook first"; else
  echo "FAIL: make pipeline printed '$got' first"; fails=$((fails + 1)); fi

import_as() {
  : >"$work/sheet.csv"
  imported=$(env "$1" make -s -C "$root" -o db-up import-odometer PSQL_APP="echo psql" T=00000000-0000-4000-8000-000000000001 F="$work/sheet.csv" "${@:2}" 2>&1)
}
import_as COMMIT=1
if [[ "$imported" == *'nothing was written'* && "$imported" != *odometer_import_commit* ]]; then echo "PASS: an inherited COMMIT=1 still runs dry"; else
  echo "FAIL: an inherited COMMIT=1 ran: $imported"; fails=$((fails + 1)); fi
import_as X=1 COMMIT=1
if [[ "$imported" == *odometer_import_commit* ]]; then echo "PASS: a typed COMMIT=1 loads"; else
  echo "FAIL: a typed COMMIT=1 ran: $imported"; fails=$((fails + 1)); fi
import_as X=1 'F=$(shell echo INJECTED >&2)x"; echo INJECTED; "'
if grep -qx INJECTED <<<"$imported"; then echo "FAIL: make ran a command in F: $imported"; fails=$((fails + 1)); else
  echo "PASS: make runs no command in F"; fi

gh_cmd='gh pr view 1'
token_case() {
  local label=$1 want=$2 rc json
  shift 2
  json=$(jq -n --arg c "$gh_cmd" '{hook_event_name:"PreToolUse",tool_name:"Bash",tool_input:{command:$c}}')
  env -u GH_TOKEN -u CLAUDE_CODE_REMOTE "$@" bash "$root/.claude/hooks/gh-token-required.sh" <<<"$json" >"$work/tok.out" 2>"$work/tok.err"
  rc=$?
  if [ "$rc" -ne "$want" ]; then
    echo "FAIL: $label exited $rc, not $want"; fails=$((fails + 1)); return
  fi
  if [ "$want" -eq 2 ]; then
    if ! grep -q 'docs/runbooks/github-access.md' "$work/tok.err" || [ -s "$work/tok.out" ]; then
      echo "FAIL: $label did not name the runbook on stderr, or wrote stdout"; fails=$((fails + 1)); return
    fi
  elif [ -s "$work/tok.out" ] || [ -s "$work/tok.err" ]; then
    echo "FAIL: $label printed output on a pass"; fails=$((fails + 1)); return
  fi
  echo "PASS: $label"
}
token_case "T1 gh hook refuses an unset token" 2
if grep -q 'step 4' "$work/tok.err"; then
  echo "FAIL: T1 names step 4"; fails=$((fails + 1))
else echo "PASS: T1 names no step 4"; fi
token_case "T2 gh hook refuses an empty token" 2 GH_TOKEN=
token_case "T3 gh hook refuses a classic token" 2 GH_TOKEN=ghp_tyre473classic
if grep -q 'ghp_tyre473classic' "$work/tok.err"; then
  echo "FAIL: T3 echoed the token's value"; fails=$((fails + 1))
else echo "PASS: T3 never echoes the token's value"; fi
token_case "T4 gh hook passes a github_pat_ token" 0 GH_TOKEN=github_pat_tyre473test
token_case "T5 gh hook passes a cloud session with no token" 0 CLAUDE_CODE_REMOTE=true
token_case "T6 gh hook passes a cloud session whatever the token" 0 CLAUDE_CODE_REMOTE=true GH_TOKEN=ghp_tyre481classic
token_case "T7 gh hook refuses an empty CLAUDE_CODE_REMOTE" 2 CLAUDE_CODE_REMOTE=
token_case "T8 gh hook refuses CLAUDE_CODE_REMOTE=false" 2 CLAUDE_CODE_REMOTE=false
token_case "T9 gh hook refuses CLAUDE_CODE_REMOTE=1" 2 CLAUDE_CODE_REMOTE=1
gh_cmd=$'for f in a b; do\n  echo "$f"\ndone'
token_case "T10 gh hook passes a loop that never calls gh" 0
gh_cmd=$'for n in 1 2; do\n  gh pr view "$n"\ndone'
token_case "T11 gh hook refuses a loop that calls gh" 2
if env -u GH_TOKEN -u CLAUDE_CODE_REMOTE bash "$root/.claude/hooks/gh-token-required.sh" <<<'not json' >/dev/null 2>&1; then
  echo "FAIL: T12 gh hook passes a call it cannot read"; fails=$((fails + 1)); else echo "PASS: T12 gh hook refuses a call it cannot read"; fi

mkdir -p "$work/gate/repo/scripts" "$work/gate/bin"
git init -q "$work/gate/repo"
git -C "$work/gate/repo" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m a
gate_head=$(git -C "$work/gate/repo" rev-parse HEAD)
printf '#!/usr/bin/env bash\necho "$*" >"%s/judged"\nexit "$GATE_RC"\n' "$work/gate" >"$work/gate/repo/scripts/visual-check.sh"
printf '#!/usr/bin/env bash\n[ "$*" = "pr view $PR --json headRefOid --jq .headRefOid" ] && printf "%%s\\n" "$PR_HEAD"\n' >"$work/gate/bin/gh"
chmod +x "$work/gate/bin/gh"
gate_case() {
  local label=$1 want=$2 want_judged=$3 cmd=$4 rc judged=""
  shift 4
  rm -f "$work/gate/judged"
  jq -n --arg c "$cmd" --arg d "$work/gate/repo" '{cwd:$d,tool_name:"Bash",tool_input:{command:$c}}' \
    | env PATH="$work/gate/bin:$PATH" CLAUDE_PROJECT_DIR="$work/gate/repo" GATE_RC=1 PR=12 PR_HEAD="$gate_head" "$@" \
      bash "$root/.claude/hooks/visual-gate.sh" >/dev/null 2>"$work/gate/err"
  rc=$?
  [ ! -f "$work/gate/judged" ] || judged=$(cat "$work/gate/judged")
  if [ "$rc" -eq "$want" ] && [ "$judged" = "$want_judged" ]; then echo "PASS: visual hook: $label"; else
    echo "FAIL: visual hook: $label: exit $rc, wanted $want; judged '$judged', wanted '$want_judged'; $(cat "$work/gate/err")"; fails=$((fails + 1)); fi
}
for cmd in 'gh pr ready 12' 'git push && gh pr ready 12 -R o/r' 'gh -R o/r pr ready 12' 'gh pr ready 12; echo done'; do
  gate_case "refuses, on the pull request's own commit: $cmd" 2 "gate  $gate_head" "$cmd"
done
gate_case "judges the branch that ready names" 2 "gate  $gate_head" 'gh pr ready other' PR=other
gate_case "judges the pull request at an address" 2 "gate  $gate_head" 'gh pr ready https://github.com/o/r/pull/12' PR=https://github.com/o/r/pull/12
for cmd in $'gh api repos/o/r/pulls \\\n -f title=x' 'gh api repos/o/r/pulls -f title=x' 'gh api -X POST repos/o/r/pulls --input f.json' \
  'git push origin b && gh api repos/o/r/pulls -f head=b' 'gh api graphql -f query="mutation { markPullRequestReadyForReview }"'; do
  gate_case "refuses, on the branch: ${cmd//$'\n'/ }" 2 "gate  HEAD" "$cmd"
done
for cmd in 'gh pr create --title x' 'gh pr new' $'gh pr create \\\n --title x' 'gh pr create --title x && git branch -d old' 'gh pr create --title x --body "no --draft here"' \
  'gh pr create --draft=false' 'gh pr create --title x --draft' 'gh pr ready' 'gh pr ready -R o/r 12' 'gh pr ready "$n"' \
  'gh pr create --draft --title x && gh pr ready 12' $'gh pr create --draft --title x\ngh pr ready 12' 'gh pr ready 12 --undo && gh pr ready 12' \
  'gh pr create --draft --title x && gh pr ready; echo done' '(gh pr create --draft --title x && gh pr ready)' \
  'gh pr create --draft --title x && gh api graphql -f query="mutation { markPullRequestReadyForReview }"' \
  'gh pr create --title x --body "Opened with gh pr create --draft first"'; do
  gate_case "asks for the one form: ${cmd//$'\n'/ }" 2 "" "$cmd" GATE_RC=0
done
gate_case "allows a pull request that passes" 0 "gate  $gate_head" 'gh pr ready 12' GATE_RC=0
gate_case "refuses when the pull request cannot be read" 2 "" 'gh pr ready 12' PR=13
gate_case "refuses a commit that is not here" 2 "" 'gh pr ready 12' PR_HEAD=0123456789012345678901234567890123456789
for cmd in 'gh pr ready 12 --undo' 'gh pr ready --undo 12' 'gh pr create --draft --title "A & B; c"' $'gh pr create \\\n --draft --body "one\ntwo"' 'gh pr view 12' 'gh api repos/o/r/pulls' \
  'gh api "repos/o/r/pulls?state=open"' 'gh api repos/o/r/pulls/12 -X PATCH -f body=x' 'gh api repos/o/r/pulls/12/comments -f body=x'; do
  gate_case "leaves alone: ${cmd//$'\n'/ }" 0 "" "$cmd"
done
if CLAUDE_PROJECT_DIR="$work/gate/repo" bash "$root/.claude/hooks/visual-gate.sh" <<<'not json' >/dev/null 2>&1; then
  echo "FAIL: visual hook passes a call it cannot read"; fails=$((fails + 1)); else echo "PASS: visual hook refuses a call it cannot read"; fi

pipe_case() {
  local label=$1 want=$2 cmd=$3 rc json
  json=$(jq -Rs '{hook_event_name:"PreToolUse",tool_name:"Bash",tool_input:{command:.}}' <<<"$cmd")
  bash "$root/.claude/hooks/gate-not-piped.sh" <<<"$json" >"$work/pipe.out" 2>"$work/pipe.err"
  rc=$?
  label=${label//$'\n'/ }
  if [ "$rc" -ne "$want" ]; then
    echo "FAIL: ${label:0:110} exited $rc, not $want"; fails=$((fails + 1)); return
  fi
  echo "PASS: ${label:0:110}"
}
long=$(printf 'a line of a long file\n%.0s' $(seq 2000))
for cmd in 'make lint | tail -5' 'make lint|tail' 'make api-test | tail' 'make db-test | tail -5' \
  'make web-test | tail -5' 'make -C web test | tail' 'make check |& tail' '(make lint) | tail' \
  'npx vitest run src/a.test.ts | tail' 'cd web && npx tsc --noEmit 2>&1 | head' 'npm run build | tail' \
  'make web-production | tail' 'make visual-gate | tail' 'make web-bundle | tail' 'make deps-age | tail' 'npm run e2e | tail' \
  'npm run e2e:production | tail' 'npm run bundle:check | tail' 'npm run lint:css | tail' 'npm run format:check | tail' \
  'go test ./... | tail' 'gh pr checks 58 --watch --fail-fast | tail -20' 'gh run watch 1 | tail' 'gh run view 1 | grep ok' \
  'make check | grep make -n' "make lint 2>&1 | grep -E 'make .*Error' -n" 'gh pr checks 5 | jq --json x' \
  'npm --prefix web run lint 2>&1 | tail' 'npm run --silent test | tail' 'npx --no-install tsc | tail' \
  'go -C api test ./... | tail' 'gh -R o/r pr checks 5 | tail' 'bash -c "make check" | tail' "sh -e -c 'cd web && npm test' | tail" \
  'make lint | tail # pipefail' $'make \\\n lint | tail' $'make check \\\n  | tail' 'bash -c "make check | tail"' \
  "sh -c 'make check 2>&1 | tail'" 'bash -lc "make check | tail"' 'eval "make check | tail"' 'out=$(make check | tail)' 'echo "$(make check | tail)"' 'echo "`make check | tail`"' \
  'sleep 1 & make check | tail' $'# it\'s the full gate\nmake check 2>&1 | tail -40\necho \'done\'' \
  "echo it\\'s; make check | tail; echo it\\'s" $'bash <<\'EOF\'\nmake check | tail\nEOF' \
  $'docker compose exec -T api bash <<\'EOF\'\ngo test ./... 2>&1 | tail -20\nEOF' \
  $'cat <<\'EOF\' | bash\nmake check | tail\nEOF' $'cat > f <<\'EOF\'\n'"$long"$'\nEOF\nmake check | tail -5' \
  "go test -run 'A|B' ./..." $'cat > f <<\'EOF\'\nmake check | tail\nEOF' 'git commit -m "fix: refuse make check | tail"'; do
  pipe_case "pipe hook refuses: $cmd" 2 "$cmd"
done
for cmd in 'make db-test' "set -o pipefail; go test -run 'A|B' ./..." 'make -n lint | head' \
  'set -o pipefail; make check | tail' 'set -euo pipefail; make check | tail' 'make check | tail; echo "${PIPESTATUS[0]}"' \
  'make check > log 2>&1; tail log | cat' 'make lint || echo failed' 'git log | make lint' 'gh pr view 3 | head' \
  'gh pr diff 3 | head' 'gh run view 123 --log-failed | tail -50' 'gh pr checks 5 --json name,state | jq .' 'git log | head' \
  'rg "run make check" docs | head' 'rg -c "npm test" docs | head' 'npm --prefix web ls | head' 'gh -R o/r run view 1 --log | tail'; do
  pipe_case "pipe hook allows: $cmd" 0 "$cmd"
done

unset TYRE_PROMOTE
mkdir -p "$work/home"
export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
push_cases=0
remote="$work/push/remote.git"
prepo="$work/push/repo"
mkdir -p "$work/push"
git init -q --bare -b develop "$remote"
git init -q -b develop "$prepo"
mkdir -p "$prepo/.githooks"
cp "$root/.githooks/pre-push" "$prepo/.githooks/pre-push" 2>/dev/null
(
  cd "$prepo" || exit 1
  git add --chmod=+x .githooks/pre-push
  git commit -q -m A
  git remote add origin "$remote"
  git push -q origin develop develop:main
  git config core.hooksPath .githooks
  git commit -q --allow-empty -m B
  git switch -q -c TYRE-1-feature
  git commit -q --allow-empty -m F
) >/dev/null 2>&1
cd "$prepo" || exit 1

remote_ref() { git -C "$remote" rev-parse -q --verify "$1" 2>/dev/null; }
snapshot() { git -C "$remote" for-each-ref --format='%(refname) %(objectname)'; }
push_fail() { echo "FAIL: $1 ($2)"; fails=$((fails + 1)); }
push_out=""
push_rc=0
run_push() { push_out=$("$@" 2>&1); push_rc=$?; }

refused() {
  local label=$1 dest=$2 rev=$3 before after
  shift 3
  push_cases=$((push_cases + 1))
  if [ "$rev" = delete ]; then
    [ -n "$(remote_ref "refs/heads/$dest")" ] || { push_fail "$label" "vacuous: refs/heads/$dest is not on the remote"; return; }
  else
    [ "$(git rev-parse "$rev")" != "$(remote_ref "refs/heads/$dest")" ] || { push_fail "$label" "vacuous: remote $dest already at $rev"; return; }
  fi
  before=$(snapshot)
  run_push "$@"
  after=$(snapshot)
  if [ "$push_rc" -eq 0 ]; then push_fail "$label" "exit 0"; return; fi
  case "$push_out" in *"pre-push: refused"*) ;; *) push_fail "$label" "no 'pre-push: refused' in output: $push_out"; return ;; esac
  if [ "$before" != "$after" ]; then push_fail "$label" "the remote moved"; return; fi
  echo "PASS: refused $label"
}
refused_delete() {
  local label=$1 dest=$2
  shift 2
  refused "$label" "$dest" delete "$@"
  case "$push_out" in *"delete refs/heads/$dest"*) ;; *) push_fail "$label" "refusal lacks 'delete refs/heads/$dest'" ;; esac
}
pushed() {
  local label=$1 ref=$2 want=$3 dm dn
  shift 3
  push_cases=$((push_cases + 1))
  [ "$want" = absent ] && want=""
  [ "$(remote_ref "$ref")" != "$want" ] || { push_fail "$label" "vacuous: $ref already at the wanted value"; return; }
  dm=$(remote_ref refs/heads/develop)
  dn=$(remote_ref refs/heads/main)
  run_push "$@"
  if [ "$push_rc" -ne 0 ]; then push_fail "$label" "exit $push_rc: $push_out"; return; fi
  case "$push_out" in *"pre-push: refused"*) push_fail "$label" "refused"; return ;; esac
  if [ "$(remote_ref "$ref")" != "$want" ]; then push_fail "$label" "$ref is not at the wanted value"; return; fi
  if [ "$ref" != refs/heads/develop ] && [ "$(remote_ref refs/heads/develop)" != "$dm" ]; then push_fail "$label" "develop moved"; return; fi
  if [ "$ref" != refs/heads/main ] && [ "$(remote_ref refs/heads/main)" != "$dn" ]; then push_fail "$label" "main moved"; return; fi
  echo "PASS: pushed $label"
}
noop() {
  local label=$1 before after
  shift
  push_cases=$((push_cases + 1))
  before=$(snapshot)
  run_push "$@"
  after=$(snapshot)
  if [ "$push_rc" -eq 0 ] && [ "$before" = "$after" ]; then echo "PASS: noop $label"; else
    push_fail "$label" "exit $push_rc: $push_out"; fi
}
commit() { git commit -q --allow-empty -m "$1"; }

F=$(git rev-parse TYRE-1-feature)
B=$(git rev-parse develop)
pushed P1 refs/heads/TYRE-1-feature "$F" git push -q -u origin TYRE-1-feature
commit p2
F=$(git rev-parse HEAD)
pushed P2 refs/heads/TYRE-1-feature "$F" git push -q
commit p3
F=$(git rev-parse HEAD)
pushed P3 refs/heads/TYRE-1-feature "$F" git push -q origin HEAD
refused R4 develop develop git push -q origin develop
refused R5 main HEAD git push -q origin HEAD:main
refused R6 main "$B" git push -q origin "$B:refs/heads/main"
refused R7 develop TYRE-1-feature git push -q origin +TYRE-1-feature:develop
refused R8 develop delete git push -q origin :develop
refused R9 develop develop git push -q --all origin
refused R10 develop develop git push -q --mirror origin
refused R11 develop develop git push -q origin 'refs/heads/*:refs/heads/*'
refused R12 develop develop git push -q origin :
commit r13
refused R13 develop develop git push -q origin TYRE-1-feature develop
F=$(git rev-parse TYRE-1-feature)
pushed P14 refs/heads/develop-notes "$F" git push -q origin TYRE-1-feature:develop-notes
pushed P15 refs/heads/TYRE-9-main "$F" git push -q origin TYRE-1-feature:TYRE-9-main
pushed P16 refs/heads/TYRE-9-main absent git push -q origin :TYRE-9-main
git switch -q develop
refused R18 develop develop git push -q -u origin "$(git branch --show-current)"
refused R19 develop HEAD git push -q -u origin HEAD
refused R20 develop HEAD bash -c 'cd "$1" && git -C "$2" push -q origin HEAD' _ "$work" "$prepo"
refused R21 develop develop bash -c 'b=develop; git push -q origin "$b"'
refused R22 develop develop sh -c 'git push -q origin develop'
refused R23 develop develop bash -c 'eval "git push -q origin develop"'
refused R24 develop develop git push -q "$remote" develop
pushed P25 refs/heads/TYRE-9-from-develop "$B" git push -q origin HEAD:refs/heads/TYRE-9-from-develop
git switch -q -c TYRE-2-tracks
commit r26
git config branch.TYRE-2-tracks.remote origin
git config branch.TYRE-2-tracks.merge refs/heads/develop
git config push.default upstream
refused R26 develop TYRE-2-tracks git push -q
git config --unset push.default
git worktree add -q "$work/push/wt" -b TYRE-3-wt develop
git -C "$work/push/wt" commit -q --allow-empty -m wt
W=$(git -C "$work/push/wt" rev-parse HEAD)
pushed P27 refs/heads/TYRE-3-wt "$W" git -C "$work/push/wt" push -q -u origin TYRE-3-wt
refused R28 main "$W" git -C "$work/push/wt" push -q origin HEAD:main
refused R29 develop develop env TYRE_PROMOTE=0 git push -q origin develop
refused R30 develop develop env TYRE_PROMOTE=true git push -q origin develop
refused R31 develop develop env TYRE_PROMOTE= git push -q origin develop
pushed P32 refs/heads/main "$B" env TYRE_PROMOTE=1 git push -q origin develop:main
refused_delete D34 main env TYRE_PROMOTE=1 git push -q origin :main
refused_delete D35 develop env TYRE_PROMOTE=1 git push -q origin :develop
pushed P17 refs/tags/main "$F" git push -q origin TYRE-1-feature:refs/tags/main
noop N33 git push -q origin "$(remote_ref refs/heads/main):refs/heads/main"
if [ "$push_cases" -ne 35 ]; then push_fail "push cases" "ran $push_cases push cases, not 35"; fi

cs="$work/comment-style"
mkdir -p "$cs/scripts" "$cs/api"
cp "$root/scripts/check-comment-style.mjs" "$cs/scripts/"
id="FR-INS"-012
git -C "$cs" init -q -b develop
printf '// An older rule (%s)\nfunc f() {}\n' "$id" >"$cs/api/old.go"
git -C "$cs" add -A
git -C "$cs" -c user.name=t -c user.email=t@example.test commit -q -m base
git -C "$cs" update-ref refs/remotes/origin/develop HEAD
cs=$(cd "$cs" && { pwd -W 2>/dev/null || pwd; })
cs_case() {
  local label=$1 want=$2 file=$3 rc
  jq -n --arg f "$file" '{tool_input:{file_path:$f}}' | CLAUDE_PROJECT_DIR="$cs" bash "$root/.claude/hooks/comment-style.sh" >/dev/null 2>"$work/cs.err"
  rc=$?
  if [ "$rc" -eq "$want" ]; then echo "PASS: $label"; else
    echo "FAIL: $label: exit $rc, wanted $want: $(cat "$work/cs.err")"; fails=$((fails + 1)); fi
}
printf '// A new rule (%s)\nfunc g() {}\n' "$id" >"$cs/api/new.go"
cs_case "comment hook refuses an ID in a new comment" 2 "$cs/api/new.go"
printf '// An older rule (%s)\nfunc f() { g() }\n' "$id" >"$cs/api/old.go"
cs_case "comment hook leaves an ID in a comment the branch did not touch" 0 "$cs/api/old.go"
git -C "$cs" update-ref -d refs/remotes/origin/develop
cs_case "comment hook without origin/develop judges only the tree-wide rules" 0 "$cs/api/new.go"
printf '// %s: retry\nfunc g() {}\n' "TO""DO" >"$cs/api/new.go"
cs_case "comment hook without origin/develop still refuses a TODO with no ticket" 2 "$cs/api/new.go"
printf '// %s: retry\n' "TO""DO" >"$work/outside.go"
cs_case "comment hook leaves a file outside the project alone" 0 "$(cd "$work" && { pwd -W 2>/dev/null || pwd; })/outside.go"

mig="$work/migration"
mkdir -p "$mig/db/migrations"
git -C "$mig" init -q -b develop
echo "select 1;" >"$mig/db/migrations/000001_a.up.sql"
git -C "$mig" add -A
git -C "$mig" commit -q -m base
git -C "$mig" update-ref refs/remotes/origin/develop HEAD
git -C "$mig" switch -q -c topic
echo "select 2;" >"$mig/db/migrations/000002_b.up.sql"
git -C "$mig" add -A
git -C "$mig" commit -q -m topic
mig=$(cd "$mig" && { pwd -W 2>/dev/null || pwd; })
mig_case() {
  local label=$1 want=$2 file=$3 said=$4 rc
  jq -n --arg f "$file" '{tool_input:{file_path:$f}}' | CLAUDE_PROJECT_DIR="$mig" bash "$root/.claude/hooks/migration-immutable.sh" >/dev/null 2>"$work/mig.err"
  rc=$?
  if [ "$rc" -eq "$want" ] && { [ -z "$said" ] || grep -qF -- "$said" "$work/mig.err"; }; then echo "PASS: $label"; else
    echo "FAIL: $label: exit $rc, wanted $want: $(cat "$work/mig.err")"; fails=$((fails + 1)); fi
}
mig_case "migration hook refuses an edit to a merged migration, and names the next number" 2 "$mig/db/migrations/000001_a.up.sql" 000003
mig_case "migration hook names the file to edit for a function or view" 2 "$mig/db/migrations/000001_a.up.sql" "edit db/routines/<name>.sql"
mig_case "migration hook leaves the branch's own migration alone" 0 "$mig/db/migrations/000002_b.up.sql" ""
mig_case "migration hook leaves a new migration alone" 0 "$mig/db/migrations/000003_c.up.sql" ""
merged=$(git -C "$mig" rev-parse origin/develop:db/migrations/000001_a.up.sql)
echo "$merged  000001_a.up.sql  replaces $merged" >"$mig/db/migrations.sum"
mig_case "migration hook opens the migration marked as the one that failed" 0 "$mig/db/migrations/000001_a.up.sql" ""
echo "$merged  000001_a.up.sql  replaces ${merged//[0-7]/8}" >"$mig/db/migrations.sum"
mig_case "migration hook keeps one closed whose correction has merged" 2 "$mig/db/migrations/000001_a.up.sql" "already on"
echo "$merged  000002_b.up.sql  replaces $merged" >"$mig/db/migrations.sum"
mig_case "migration hook keeps one closed when another is marked" 2 "$mig/db/migrations/000001_a.up.sql" "already on"

if [ "$fails" -ne 0 ]; then
  echo "$fails CASE(S) FAILED"
  exit 1
fi
echo "ALL HOOK CASES PASSED"

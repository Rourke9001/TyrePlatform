#!/usr/bin/env bash
set -uo pipefail

usage() { echo "usage: make guard-check [CLOUD=1]" >&2; exit 2; }
cloud=0
case $# in
  0) ;;
  1) if [ "$1" = --cloud ]; then cloud=1; else usage; fi ;;
  *) usage ;;
esac

top=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "guard-check: not inside a git work tree" >&2; exit 2; }
cd "$top" || exit 2

repo=Rourke9001/TyrePlatform
failed=0
ok() { echo "OK row $1: $2"; }
bad() { echo "FAIL row $1: $2: $3. Fix: $4"; failed=1; }
unchecked() { echo "UNCHECKED row $1: $2: $3. Run make guard-check again once any FAIL row is fixed; if row $1 stays UNCHECKED, $4"; failed=1; }

hooks_path=$(git config --get core.hooksPath 2>/dev/null | tr -d '\r')
hook_mode=$(git ls-files -s -- .githooks/pre-push 2>/dev/null | cut -d' ' -f1)
if [ "$hooks_path" != .githooks ]; then
  bad 1 "push hook installed" "core.hooksPath is '${hooks_path:-unset}', not .githooks" "make hooks-install, on a checkout whose .githooks/pre-push is 100755 in git"
elif [ ! -f .githooks/pre-push ]; then
  bad 1 "push hook installed" ".githooks/pre-push is missing" "make hooks-install, on a checkout whose .githooks/pre-push is 100755 in git"
elif [ "$hook_mode" != 100755 ]; then
  bad 1 "push hook installed" ".githooks/pre-push is mode ${hook_mode:-untracked} in git, not 100755" "make hooks-install, on a checkout whose .githooks/pre-push is 100755 in git"
else
  ok 1 "push hook installed"
fi

if [ -n "${TYRE_PROMOTE+set}" ]; then
  bad 2 "TYRE_PROMOTE not set" "TYRE_PROMOTE is set in this environment" "unset TYRE_PROMOTE; only the owner's promotion push sets it (docs/runbooks/github-access.md)"
else
  ok 2 "TYRE_PROMOTE not set"
fi

github_answered=0
if ids=$(gh api "repos/$repo/rules/branches/develop" --jq '[.[] | select(.type == "pull_request") | .ruleset_id] | unique | .[]' 2>/dev/null); then github_answered=1; fi
ids=${ids//$'\r'/}
pr_held=0
unread=""
[ "$github_answered" -eq 1 ] || unread="develop's rules"
if [ "$github_answered" -eq 1 ] && [ -n "$ids" ]; then
  for id in $ids; do
    bypass=$(gh api "repos/$repo/rulesets/$id" --jq '.current_user_can_bypass // "absent"' 2>/dev/null)
    bypass_rc=$?
    bypass=${bypass//$'\r'/}
    if [ "$bypass_rc" -ne 0 ]; then unread="a pull request ruleset on develop"
    elif [ "$bypass" = never ]; then pr_held=1; fi
  done
fi
if [ "$pr_held" -eq 1 ]; then
  ok 3 "develop needs a pull request"
elif [ -n "$unread" ]; then
  unchecked 3 "develop needs a pull request" "gh could not read $unread" "docs/runbooks/github-access.md, The ruleset"
elif [ -z "$ids" ]; then
  bad 3 "develop needs a pull request" "no ruleset requires a pull request on develop" "docs/runbooks/github-access.md, The ruleset"
else
  bad 3 "develop needs a pull request" "no pull request ruleset on develop is one this session's GitHub user cannot bypass" "docs/runbooks/github-access.md, The ruleset"
fi

if [ "$cloud" -eq 1 ]; then exit "$failed"; fi

token_step="docs/runbooks/github-access.md, The local token"
case "${GH_TOKEN:-}" in
  github_pat_*) ok 4 "restricted gh token" ;;
  *) bad 4 "restricted gh token" "GH_TOKEN is not a fine-grained github_pat_ token" "$token_step" ;;
esac

# GitHub checks the token's permissions before it looks up the ref, so patching
# a missing ref tests write access and changes nothing.
sha=$(git rev-parse HEAD 2>/dev/null | tr -d '\r')
resp=$(gh api -i -X PATCH "repos/$repo/git/refs/heads/tyre-473-no-such-ref" -f "sha=$sha" 2>&1)
resp=${resp//$'\r'/}
code=$(printf '%s\n' "$resp" | grep -Eo -m1 '^HTTP/[0-9.]+ [0-9]{3}' | grep -Eo '[0-9]{3}$')
if [ "$code" = 403 ] && [[ "$resp" == *"Resource not accessible by personal access token"* ]]; then
  ok 5 "token cannot write a branch"
elif [ "$code" = 401 ]; then
  bad 5 "token cannot write a branch" "GitHub refused the token (HTTP 401), so it is expired or revoked" "docs/runbooks/github-access.md, When a token expires or leaks"
elif [[ "$code" == 2?? || "$code" == 409 || "$code" == 422 ]]; then
  bad 5 "token cannot write a branch" "the probe write got HTTP $code, so GitHub let this token try the write" "$token_step"
else
  seen=${code:+HTTP $code}
  [ "$code" = 403 ] && seen="HTTP 403 without GitHub's refusal of the token's permissions"
  unchecked 5 "token cannot write a branch" "the probe write got ${seen:-no status line}" "$token_step"
fi

helper=$(git config --get-all credential.https://github.com.helper 2>/dev/null | tail -n 1 | tr -d '\r')
if [[ "$helper" == *"auth git-credential"* ]]; then
  bad 6 "git signs in by its own credential" "git's last helper for github.com is gh's, so a push would sign in as the token" "docs/runbooks/github-access.md, Git's own credential"
elif GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never GIT_ASKPASS= SSH_ASKPASS= git push --dry-run origin HEAD:refs/heads/tyre-473-guard-check >/dev/null 2>&1; then
  ok 6 "git signs in by its own credential"
elif [ "$github_answered" -eq 1 ]; then
  bad 6 "git signs in by its own credential" "a dry-run push to origin failed without a prompt" "docs/runbooks/github-access.md, Git's own credential"
else
  unchecked 6 "git signs in by its own credential" "a dry-run push to origin failed without a prompt, and so did row 3's rules read" "docs/runbooks/github-access.md, Git's own credential"
fi

exit "$failed"

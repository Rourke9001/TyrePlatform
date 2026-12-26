#!/usr/bin/env bash
set -uo pipefail
refuse() { echo "$*" >&2; exit 2; }
input=$(cat)
cmd=$(jq -er '.tool_input.command' <<<"$input" 2>/dev/null | tr -d '\r') || refuse "The visual check's hook could not read this command."
wrap=$'\\\n'
cmd=${cmd//"$wrap"/ }

end='[^;|&'$'\n'']*'
opens_api="gh[[:space:]]${end}api[[:space:]]${end}/pulls([[:space:]\"']${end})?"
sends='(^|[[:space:]])(-f|-F|--field|--raw-field|--input|(-X|--method)[= ]*["'"'"']?POST)'
number=
if [[ "$cmd" =~ gh[[:space:]]${end}pr[[:space:]]+ready($end) ]]; then
  rest=${BASH_REMATCH[1]}
  [[ "$rest" == *--undo* ]] && exit 0
  [[ "$rest" =~ (^|[[:space:]/])([0-9]+)([[:space:]\"\']|$) ]] && number=${BASH_REMATCH[2]}
  kind=ready
elif [[ "$cmd" =~ gh[[:space:]]${end}pr[[:space:]]+create($end) ]]; then
  [[ "${BASH_REMATCH[1]}" =~ [[:space:]](--draft|-d)([[:space:]]|$) ]] && exit 0
  kind=branch
elif [[ "$cmd" == *markPullRequestReadyForReview* ]]; then
  kind=branch
elif [[ "$cmd" =~ $opens_api ]] && [[ "${BASH_REMATCH[0]}" =~ $sends ]]; then
  kind=branch
else
  exit 0
fi

cd "$(jq -r '.cwd // empty' <<<"$input" | tr -d '\r')" 2>/dev/null || cd "${CLAUDE_PROJECT_DIR:?}" || refuse "No checkout to judge."
if [ "$kind" = ready ]; then
  head=$(gh pr view $number --json headRefOid --jq .headRefOid | tr -d '\r') || refuse "The pull request's last commit could not be read, so the visual check cannot be judged."
  git cat-file -e "$head^{commit}" 2>/dev/null || refuse "The pull request's last commit, $head, is not in this checkout. Fetch it first."
else
  head=HEAD
fi
out=$(bash "$CLAUDE_PROJECT_DIR/scripts/visual-check.sh" gate "" "$head" 2>&1) && exit 0
refuse "$out
This pull request changes what somebody sees, so it needs a look first: docs/how-work-runs.md, Visual check."

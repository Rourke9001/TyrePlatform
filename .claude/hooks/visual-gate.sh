#!/usr/bin/env bash
set -uo pipefail
refuse() { echo "$*" >&2; exit 2; }
input=$(cat)
cmd=$(jq -er '.tool_input.command' <<<"$input" 2>/dev/null | tr -d '\r') || refuse "The visual check's hook could not read this command."
wrap=$'\\\n'
cmd=${cmd//"$wrap"/ }

end='[^;|&'$'\n'']*'
opens="gh[[:space:]]${end}pr[[:space:]]+(create|new)([[:space:]]+[^[:space:];|&]+)?"
readies="gh[[:space:]]${end}pr[[:space:]]+ready([[:space:]]+[^[:space:];|&]+)?($end)"
opens_api="gh[[:space:]]${end}api[[:space:]]${end}/pulls([[:space:]\"']${end})?"
sends='(^|[[:space:]])(-f|-F|--field|--raw-field|--input|(-X|--method)[= ]*["'"'"']?POST)'
head=HEAD
if [[ "$cmd" =~ $opens || "$cmd" =~ $readies ]]; then
  [ "$(grep -oE '(^|[[:space:]])pr[[:space:]]+(create|new|ready)([^[:alnum:]_-]|$)|markPullRequestReadyForReview' <<<"$cmd" | wc -l)" -le 1 ] ||
    refuse "Write one gh pr create or gh pr ready in a command, and the text of a pull request in a file."
fi
if [[ "$cmd" =~ $opens ]]; then
  read -r first <<<"${BASH_REMATCH[2]}"
  [ "$first" = --draft ] && exit 0
  refuse "Open it as a draft, with that option first: gh pr create --draft --title ... --body-file ..."
elif [[ "$cmd" =~ $readies ]]; then
  read -r pull <<<"${BASH_REMATCH[1]}"
  [[ " $pull ${BASH_REMATCH[2]} " == *" --undo "* ]] && exit 0
  [[ "$pull" =~ ^[[:alnum:]][[:alnum:]:/._-]*$ ]] || refuse "Name the pull request first: gh pr ready 12"
  head=
elif [[ "$cmd" != *markPullRequestReadyForReview* ]] && ! { [[ "$cmd" =~ $opens_api ]] && [[ "${BASH_REMATCH[0]}" =~ $sends ]]; }; then
  exit 0
fi

cd "$(jq -r '.cwd // empty' <<<"$input" | tr -d '\r')" 2>/dev/null || cd "${CLAUDE_PROJECT_DIR:?}" || refuse "No checkout to judge."
if [ -z "$head" ]; then
  head=$(gh pr view "$pull" --json headRefOid --jq .headRefOid | tr -d '\r') || refuse "The pull request's last commit could not be read, so the visual check cannot be judged."
  git cat-file -e "$head^{commit}" 2>/dev/null || refuse "The pull request's last commit, $head, is not in this checkout. Fetch it first."
fi
out=$(bash "$CLAUDE_PROJECT_DIR/scripts/visual-check.sh" gate "" "$head" 2>&1) && exit 0
refuse "$out
This pull request changes what somebody sees, so it needs a look first: docs/how-work-runs.md, Visual check."

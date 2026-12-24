#!/usr/bin/env bash
# A gate piped into tail exits with tail's status, so a failed gate reads as a pass.
# This has to run before the command: afterwards nothing in the output shows it.
set -uo pipefail
raw=$(jq -r '.tool_input.command // empty' 2>/dev/null | tr -d '\r') || exit 0
[[ -z "$raw" ]] && exit 0
case "$raw" in *PIPESTATUS*|*"o pipefail"*) exit 0 ;; esac

# A bar inside quotes or a heredoc is text, not a pipe, unless a shell runs that text.
runs='(^|[[:space:]])((ba|z|da)?sh[[:space:]]+-[a-z]*c|eval)[[:space:]]'
if [[ "$raw" =~ $runs ]]; then cmd=$(tr -d "\"'" <<<"$raw"); else
cmd=$(jq -rn --arg c "$raw" '$c
  | gsub("\\\\\n"; " ")
  | gsub("<<-?\\s*[\"\u0027]?(?<w>\\w+)[\"\u0027]?(?<rest>[^\n]*)\n[\\s\\S]*?\n\\s*\\k<w>(?=\\n|$)"; .rest)
  | gsub("\"(?<d>(\\\\[\\s\\S]|[^\"\\\\])*)\"|\u0027[^\u0027]*\u0027"; if (.d // "" | test("[$][(]|`")) then .d else "Q" end)' | tr -d '\r')
fi

gates='make[[:space:]]+([^|]*[[:space:]])?(check|check-changed|lint|fmt|test|e2e|db-reset|guard-check|db-test-privileged|[a-z0-9-]+-(test|lint|check|log))'
gates="$gates"'|npm[[:space:]]+(run[[:space:]]+)?(test|lint|typecheck|build)|npx[[:space:]]+(vitest|tsc|eslint|playwright)'
gates="$gates"'|go[[:space:]]+(test|vet|build)|gh[[:space:]]+(pr[[:space:]]+checks|run[[:space:]]+(watch|view))'
piped="(^|[[:space:](\`])($gates)([[:space:])][^|]*)?\\|"
dry='make[[:space:]]([^|]*[[:space:]])?(-[a-z]*n[a-z]*|--dry-run)([[:space:]]|$)'

# Each part is judged alone, so "make check > log 2>&1; tail log" passes: that redirects.
while IFS= read -r part; do
  [[ "$part" =~ $piped ]] || continue
  [[ "$part" =~ $dry ]] && continue
  cat >&2 <<EOF
Blocked: this pipes a check into another command, so you would read that command's exit
status and not the check's. A check that fails would look like a pass.

  $part

Either let it run without the pipe, or keep its status:

  make check > "\$TMPDIR/check.log" 2>&1; echo "EXIT=\$?"
  set -o pipefail; make check | tail -40
EOF
  exit 2
done <<< "$(printf '%s' "$cmd" | sed -E 's/\|\||&&|;| & /\n/g')"
exit 0

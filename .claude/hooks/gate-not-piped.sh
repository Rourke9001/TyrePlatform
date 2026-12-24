#!/usr/bin/env bash
# A gate piped into tail exits with tail's status, so a failed gate reads as a pass.
# This has to run before the command: afterwards nothing in the output shows it.
set -uo pipefail
cmd=$(jq -r '.tool_input.command // empty' 2>/dev/null | tr -d '\r') || exit 0
[[ -z "$cmd" ]] && exit 0
case "$cmd" in *PIPESTATUS*|*"o pipefail"*) exit 0 ;; esac

# The text is judged as it stands. A version that read quotes and heredocs as
# text missed real pipes: an apostrophe in a comment hid the gate after it. A
# false refusal costs one retry, and a missed pipe costs a gate that never ran.
cmd=${cmd//$'\\\n'/ }
start="(^|[[:space:](\`]|(-[a-z]*c|eval)[[:space:]]+[\"'])"
end='([[:space:])][^|]*)?\|'
# A string handed to a shell can close between the gate and the pipe.
shell="(^|[[:space:]/])((ba|da|z)?sh([[:space:]]+-[^[:space:]]+)*[[:space:]]+-[a-z]*c|eval)[[:space:]]+[\"']"
[[ "$cmd" =~ $shell ]] && end="[\"']?$end"
# A tool's own options, each with or without a value: npm --prefix web, go -C api.
opts='(-[^[:space:]|]+[[:space:]]+([^-[:space:]|][^[:space:]|]*[[:space:]]+)?)*'
gates='make[[:space:]]+([^|]*[[:space:]])?(check|check-changed|lint|fmt|test|e2e|db-reset|guard-check|db-test-privileged|[a-z0-9-]+-(test|lint|check|log))'
gates="$gates|npm[[:space:]]+$opts(run[[:space:]]+$opts)?(test|lint|typecheck|build)|npx[[:space:]]+$opts(vitest|tsc|eslint|playwright)"
gates="$gates|go[[:space:]]+$opts(test|vet|build)"
dry='make[[:space:]]([^|]*[[:space:]])?(-[a-z]*n[a-z]*|--dry-run)([[:space:]]|$)'
# These report CI's verdict in their exit status. With a log or --json asked
# for, they are read as data.
gh="gh[[:space:]]+$opts(pr[[:space:]]+${opts}checks|run[[:space:]]+$opts(watch|view))"
data='[[:space:]]--(log|log-failed|json)([[:space:]=]|$)'

# Each part is judged alone, so "make check > log 2>&1; tail log" passes: that redirects.
while IFS= read -r part; do
  # Only the gate's own words, up to its pipe, can excuse it: "grep make -n"
  # after the pipe is no dry run.
  if [[ "$part" =~ $start($gates)$end ]]; then
    [[ "${BASH_REMATCH[0]}" =~ $dry ]] && continue
  elif [[ "$part" =~ $start$gh$end ]]; then
    [[ "${BASH_REMATCH[0]}" =~ $data ]] && continue
  else
    continue
  fi
  cat >&2 <<EOF
Blocked: this pipes a check into another command, so you would read that command's exit
status and not the check's. A check that fails would look like a pass.

  $part

Either let it run without the pipe, or keep its status:

  make check > "\$TMPDIR/check.log" 2>&1; echo "EXIT=\$?"
  set -o pipefail; make check | tail -40
EOF
  exit 2
done <<< "$(sed -E 's/\|\||&&|;/\n/g' <<<"$cmd")"
exit 0

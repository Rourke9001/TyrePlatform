#!/usr/bin/env bash
set -uo pipefail
cmd=$(jq -r '.tool_input.command // empty' 2>/dev/null | tr -d '\r') || exit 0
[[ -z "$cmd" ]] && exit 0
case "$cmd" in *PIPESTATUS*|*"o pipefail"*) exit 0 ;; esac

cmd=${cmd//$'\\\n'/ }
start="(^|[[:space:](\`]|(-[a-z]*c|eval)[[:space:]]+[\"'])"
end='([[:space:])][^|]*)?\|'
shell="(^|[[:space:]/])((ba|da|z)?sh([[:space:]]+-[^[:space:]]+)*[[:space:]]+-[a-z]*c|eval)[[:space:]]+[\"']"
[[ "$cmd" =~ $shell ]] && end="[\"']?$end"
opts='(-[^[:space:]|]+[[:space:]]+([^-[:space:]|][^[:space:]|]*[[:space:]]+)?)*'
gates='make[[:space:]]+([^|]*[[:space:]])?(check|check-changed|lint|fmt|test|e2e|db-reset|guard-check|visual-gate|db-test-privileged|web-production|web-bundle|deps-age|[a-z0-9-]+-(test|lint|check|log))'
gates="$gates|npm[[:space:]]+$opts(run[[:space:]]+$opts)?(test|lint(:css)?|typecheck|build|e2e(:production)?|bundle:check|format:check)|npx[[:space:]]+$opts(vitest|tsc|eslint|playwright)"
gates="$gates|go[[:space:]]+$opts(test|vet|build)"
dry='make[[:space:]]([^|]*[[:space:]])?(-[a-z]*n[a-z]*|--dry-run)([[:space:]]|$)'
gh="gh[[:space:]]+$opts(pr[[:space:]]+${opts}checks|run[[:space:]]+$opts(watch|view))"
data='[[:space:]]--(log|log-failed|json)([[:space:]=]|$)'

while IFS= read -r part; do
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

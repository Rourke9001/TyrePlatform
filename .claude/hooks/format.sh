#!/usr/bin/env bash
# Format the file that was just edited, so formatting never shows up as noise in a diff.
# Prettier's settings are web/'s, so JSON elsewhere is left alone.
set -uo pipefail
file=$(jq -r '.tool_input.file_path // empty' 2>/dev/null | tr -d '\r') || exit 0
[[ -z "$file" || ! -f "$file" ]] && exit 0
case "${file//\\//}" in
  *.go) gofmt -w "$file" ;;
  */web/*.ts|*/web/*.tsx|*/web/*.js|*/web/*.mjs|*/web/*.json|*/web/*.css)
    (cd "$CLAUDE_PROJECT_DIR/web" && npx --no-install prettier --write "$file") 2>/dev/null ;;
  *.py) ruff format "$file" 2>/dev/null ;;
esac
exit 0

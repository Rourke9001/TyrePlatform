#!/usr/bin/env bash
[ "${CLAUDE_CODE_REMOTE:-}" = true ] && exit 0
case "${GH_TOKEN:-}" in github_pat_*) exit 0 ;; esac
if cmd=$(jq -er '.tool_input.command' 2>/dev/null) && ! grep -qw gh <<<"$cmd"; then exit 0; fi
echo "This session has no restricted GitHub token, so gh would run on the full stored login. docs/runbooks/github-access.md, The local token, says how to install it." >&2
exit 2

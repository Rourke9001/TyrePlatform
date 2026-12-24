#!/usr/bin/env bash
# Without the restricted token, gh uses its stored login, which can merge and push.
# Claude Code also runs this for any command it cannot parse, such as a heredoc or a loop,
# so a command that never says gh passes. docs/runbooks/github-access.md has the token.
[ "${CLAUDE_CODE_REMOTE:-}" = true ] && exit 0
case "${GH_TOKEN:-}" in github_pat_*) exit 0 ;; esac
if cmd=$(jq -er '.tool_input.command' 2>/dev/null) && ! grep -qw gh <<<"$cmd"; then exit 0; fi
echo "This session has no restricted GitHub token, so gh would run on the full stored login. docs/runbooks/github-access.md step 3 installs it." >&2
exit 2

#!/usr/bin/env bash
# Launches one ticket's pipeline, or a small-fix bundle (TYRE-412, TYRE-470, ADR-0018).
set -euo pipefail
usage='usage: make pipeline T="TYRE-<number> [TYRE-<number> ...]"'
if [ "$#" -ne 1 ] || [[ ! "$1" =~ ^TYRE-[1-9][0-9]*(\ TYRE-[1-9][0-9]*)*$ ]]; then
  echo "$usage" >&2
  exit 2
fi
# A repeated key would run the same ticket twice in one bundle.
read -ra keys <<<"$1"
if [ -n "$(printf '%s\n' "${keys[@]}" | sort | uniq -d)" ]; then
  echo "$usage" >&2
  exit 2
fi
# A run's helpers are plain subagents. Set in the caller's shell, this would
# make a named one a teammate, whose result never reaches the lead.
unset CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS
# An agent whose dispatch and agent file name no model runs on Opus, whatever
# model the lead is on (U205, ADR-0023).
export CLAUDE_CODE_SUBAGENT_MODEL=opus
# Set in the caller's shell, it would put every agent on one model (TYRE-476).
unset CLAUDE_CODE_SUBAGENT_MODEL_FORCE
# Set in the caller's shell, it would outrank --effort (TYRE-476).
unset CLAUDE_CODE_EFFORT_LEVEL
# A user's own settings can name an advisor, and every agent of a run would send
# it its whole transcript uncached. Each agent has a checker after it, so no
# agent of a run calls the advisor (TYRE-485, U219).
export CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1
# A subagent whose dispatch and agent file name no effort runs at high, not at
# the level the owner's user settings save for its model (TYRE-498, U258;
# ADR-0023).
export CLAUDE_CODE_SUBAGENT_EFFORT=high
# Cleared so the lead's make calls run as top-level makes, not nested ones (TYRE-498).
unset MAKEFLAGS MFLAGS MAKELEVEL
# The lead runs on Opus at high effort (U289). No --autocompact here: it would
# reach the red team too (docs/lessons.md, 2026-12-10).
lead=(--model opus --effort high)
# No agent of a run touches a live environment, and an "ask" rule would leave the
# run waiting for a person. The refusal reaches its subagents too (TYRE-513). The
# flag takes every word up to the next one, so it goes before --model.
deny=(--disallowedTools 'Bash(az:*)' 'Bash(terraform:*)')
# Git Bash rewrites a leading / into a Windows path when it starts claude.exe.
MSYS2_ARG_CONV_EXCL='/pipeline ' exec claude "${deny[@]}" "${lead[@]}" "/pipeline $1"

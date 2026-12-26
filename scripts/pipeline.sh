#!/usr/bin/env bash
set -euo pipefail
usage='usage: make pipeline T="TYRE-<number> [TYRE-<number> ...]"'
if [ "$#" -ne 1 ] || [[ ! "$1" =~ ^TYRE-[1-9][0-9]*(\ TYRE-[1-9][0-9]*)*$ ]]; then
  echo "$usage" >&2
  exit 2
fi
read -ra keys <<<"$1"
repeated=$(printf '%s\n' "${keys[@]}" | sort | uniq -d | paste -sd' ' -)
if [ -n "$repeated" ]; then
  echo "A ticket key is given twice: $repeated" >&2
  echo "$usage" >&2
  exit 2
fi
unset CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS
export CLAUDE_CODE_SUBAGENT_MODEL=opus
unset CLAUDE_CODE_SUBAGENT_MODEL_FORCE
unset CLAUDE_CODE_EFFORT_LEVEL
export CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1
export CLAUDE_CODE_SUBAGENT_EFFORT=high
unset MAKEFLAGS MFLAGS MAKELEVEL
export PG_DB="tyre_${keys[0]#TYRE-}"
lead=(--model opus --effort high)
deny=(--disallowedTools 'Bash(az:*)' 'Bash(terraform:*)')
MSYS2_ARG_CONV_EXCL='/pipeline ' exec claude "${deny[@]}" "${lead[@]}" "/pipeline $1"

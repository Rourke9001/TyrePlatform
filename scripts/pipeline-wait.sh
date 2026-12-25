#!/usr/bin/env bash
# A bounded wait in the foreground, for a step that must look again after a
# pause, such as close-out waiting for a CI run to be listed.
# usage: make pipeline-wait S=<whole seconds, 1 to 600>
#
# 600 s is the Bash tool's limit for one call, and make's own start-up can
# carry a wait at the cap past it, so keep a foreground wait well under it.
set -euo pipefail

usage="usage: make pipeline-wait S=<whole seconds, 1 to 600>"
# The pattern is tested before any arithmetic, so 08, +5 and a 20-digit value
# never reach the numeric comparison.
if [ "$#" -ne 1 ] || ! [[ "$1" =~ ^[1-9][0-9]{0,2}$ ]] || [ "$1" -gt 600 ]; then
  echo "$usage" >&2
  exit 2
fi
# exec leaves no shell between make and sleep when the wait is stopped.
exec sleep "$1"

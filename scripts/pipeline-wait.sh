#!/usr/bin/env bash
set -euo pipefail

usage="usage: make pipeline-wait S=<whole seconds, 1 to 600>"
if [ "$#" -ne 1 ] || ! [[ "$1" =~ ^[1-9][0-9]{0,2}$ ]] || [ "$1" -gt 600 ]; then
  echo "$usage" >&2
  exit 2
fi
exec sleep "$1"

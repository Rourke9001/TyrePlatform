#!/usr/bin/env bash
set -euo pipefail

[ "$#" -eq 1 ] || { echo "usage: $0 DIR" >&2; exit 2; }
dir=$1
[ -d "$dir" ] || { echo "::error::$dir is not a directory, so the migration head cannot be read" >&2; exit 1; }

shopt -s nullglob
head=-1
for f in "$dir"/*.up.sql; do
  v=${f##*/}
  v=${v%%_*}
  [[ "$v" =~ ^[0-9]+$ ]] || continue
  if (( 10#$v > head )); then head=$((10#$v)); fi
done

[ "$head" -ge 0 ] || { echo "::error::no NNN_*.up.sql in $dir, so the migration head cannot be read" >&2; exit 1; }
echo "$head"

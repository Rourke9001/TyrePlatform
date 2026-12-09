#!/usr/bin/env bash
# Prints the highest migration version among DIR's NNN_*.up.sql files (TYRE-434,
# ADR-0028; spec 5.6 of docs/superpowers/specs/2026-12-08-migrate-first-deploy-design.md).
# The deploy bakes it into the API image as schemaHead, and the gate holds
# the database to it, so no up file at all exits 1 and stops the build
# rather than baking an empty head.
#
# usage: migration-head.sh DIR
# Exit 0 prints the number, 1 refuses with one ::error:: line, 2 is usage.
set -euo pipefail

[ "$#" -eq 1 ] || { echo "usage: $0 DIR" >&2; exit 2; }
dir=$1
[ -d "$dir" ] || { echo "::error::$dir is not a directory, so the migration head cannot be read"; exit 1; }

shopt -s nullglob
head=-1
for f in "$dir"/*.up.sql; do
  v=${f##*/}
  v=${v%%_*}
  [[ "$v" =~ ^[0-9]+$ ]] || continue
  # 10#: a leading zero would otherwise read as octal, and 000008 fails.
  if (( 10#$v > head )); then head=$((10#$v)); fi
done

[ "$head" -ge 0 ] || { echo "::error::no NNN_*.up.sql in $dir, so the migration head cannot be read"; exit 1; }
echo "$head"

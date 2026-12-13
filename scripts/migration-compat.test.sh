#!/usr/bin/env bash
# Cases for scripts/migration-compat.sh (TYRE-508, spec D7:
# docs/superpowers/specs/2026-12-13-migration-old-image-check-design.md).
# git runs for real on repositories built here; gh, curl, docker, psql and
# python3 are stubs, each asserted to be the one on PATH before a case uses
# it, since the real gh on a developer's machine is signed in
# (docs/lessons.md, 2026-11-11).
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
script="$here/migration-compat.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/home"

# No host config, hook or signing setting can change a result.
export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=compat GIT_AUTHOR_EMAIL=compat@example.test
export GIT_COMMITTER_NAME=compat GIT_COMMITTER_EMAIL=compat@example.test

fails=0

# run_case NAME WANT_EXIT WANT_STDOUT FRAGMENT COMMAND...
# WANT_STDOUT of * skips the stdout compare; a non-empty FRAGMENT must appear
# in stdout or stderr. A stub that saw a call it does not answer leaves
# bad-call, which fails the case whatever the exit was.
run_case() {
  local name=$1 want=$2 want_out=$3 frag=$4 out err got why=""
  shift 4
  rm -f "$work/bad-call"
  out=$("$@" 2>"$work/stderr")
  got=$?
  err=$(cat "$work/stderr")
  if [ -e "$work/bad-call" ]; then
    why="stub: $(cat "$work/bad-call")"
  elif [ "$got" -ne "$want" ]; then
    why="exit $got, wanted $want"
  elif [ "$want_out" != "*" ] && [ "$out" != "$want_out" ]; then
    why="stdout '$out', wanted '$want_out'"
  fi
  if [ -z "$why" ] && [ -n "$frag" ] && [[ "$out
$err" != *"$frag"* ]]; then
    why="no '$frag' in the output"
  fi
  if [ -n "$why" ]; then
    echo "FAIL: $name ($why)"
    printf '%s\n%s\n' "$out" "$err" | sed 's/^/    /'
    fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}

# in_repo DIR ARGS...: the script with DIR as the working directory.
in_repo() {
  local dir=$1
  shift
  (cd "$dir" && bash "$script" "$@")
}

# --- git repository for the added cases (D1) ---
r="$work/added"
g() { git -C "$r" "$@"; }
put() { # path content
  mkdir -p "$(dirname "$r/$1")"
  printf '%s\n' "$2" >"$r/$1"
}
git init -q -b develop "$r"
put db/migrations/000001_a.up.sql "select 1;"
put db/migrations/000001_a.down.sql "select 1;"
g add -A && g commit -q -m c1
first=$(g rev-parse HEAD)
g branch topic
put db/migrations/000002_b.up.sql "select 2;"
put db/migrations/000002_b.down.sql "select 2;"
g add -A && g commit -q -m base
base=$(g rev-parse HEAD)
g checkout -q topic
put db/migrations/000003_c.up.sql "select 3;"
put db/migrations/000003_c.down.sql "select 3;"
put db/migrations/000001_a.up.sql "select 11;"
put db/migrations/notes.md "notes"
put api/x.go "package x"
g add -A && g commit -q -m topic
head=$(g rev-parse HEAD)

g checkout -q -b two "$first"
put db/migrations/000004_d.up.sql "select 4;"
put db/migrations/000004_d.down.sql "select 4;"
g add -A && g commit -q -m d
put db/migrations/000003_c.up.sql "select 3;"
put db/migrations/000003_c.down.sql "select 3;"
g add -A && g commit -q -m c
two=$(g rev-parse HEAD)

g checkout -q -b renamed "$first"
g mv db/migrations/000001_a.up.sql db/migrations/000005_a.up.sql
g mv db/migrations/000001_a.down.sql db/migrations/000005_a.down.sql
g commit -q -m renamed
renamed=$(g rev-parse HEAD)

g checkout -q -b none "$first"
put api/x.go "package x"
g add -A && g commit -q -m none
none=$(g rev-parse HEAD)

g checkout -q -b notes "$first"
put db/migrations/notes.md "notes"
g add -A && g commit -q -m notes
notes=$(g rev-parse HEAD)

# D1
run_case "added: an added pair is one number; the base's own and a modified file are not" 0 "000003" "" in_repo "$r" added "$base" "$head"
run_case "added: two added migrations, sorted" 0 "000003 000004" "" in_repo "$r" added "$base" "$two"
run_case "added: a migration renamed onto a new number counts as added" 0 "000005" "" in_repo "$r" added "$base" "$renamed"
run_case "added: nothing added prints an empty line" 0 "" "" in_repo "$r" added "$base" "$none"
run_case "added: a file under db/migrations that is not a migration does not count" 0 "" "" in_repo "$r" added "$base" "$notes"
run_case "added: an unknown sha is red" 1 "*" "::error::" in_repo "$r" added "$base" ffffffffffffffffffffffffffffffffffffffff
run_case "added: one argument is usage" 2 "*" "" in_repo "$r" added "$base"
run_case "an unknown subcommand is usage" 2 "*" "" in_repo "$r" promote

[ "$fails" -eq 0 ] || { echo "$fails migration-compat case(s) failed"; exit 1; }
echo "migration-compat: all cases pass"

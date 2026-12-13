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

# --- the stubs (D2 onward) ---
# gh answers only `api PATH --jq EXPR`, from a fixture named by the path with
# each of / ? & = . turned to _, through real jq. Any other call is recorded.
cat >"$work/bin/gh" <<'EOF'
#!/usr/bin/env bash
if [ "$#" -ne 4 ] || [ "$1" != api ] || [ "$3" != --jq ]; then
  echo "unexpected gh call: $*" >>"$STUB_DIR/bad-call"; exit 3
fi
printf '%s\n' "$2" >>"$STUB_DIR/gh-calls"
f="$STUB_DIR/gh/$(printf '%s' "$2" | tr '/?&=.' '_____').json"
[ -f "$f" ] || { echo "HTTP 404: Not Found" >&2; exit 1; }
jq -r "$4" <"$f" | tr -d '\r'
EOF
chmod +x "$work/bin/gh"
export STUB_DIR="$work" PATH="$work/bin:$PATH"
# The real gh on a developer's machine is signed in, so no case runs until the
# stub is the one on PATH (docs/lessons.md, 2026-11-11).
[ "$(command -v gh)" = "$work/bin/gh" ] \
  || { echo "FAIL: gh on PATH is '$(command -v gh)', not the stub, so no case can run"; exit 1; }

gh_path_file() { printf '%s/gh/%s.json' "$work" "$(printf '%s' "$1" | tr '/?&=.' '_____')"; }
gh_answer() { mkdir -p "$work/gh"; printf '%s' "$2" >"$(gh_path_file "$1")"; } # PATH JSON
gh_drop() { rm -f "$(gh_path_file "$1")"; }

s1=$(printf '1%.0s' $(seq 40))
p1=$(printf 'a%.0s' $(seq 40))
p2=$(printf 'b%.0s' $(seq 40))
p3=$(printf 'c%.0s' $(seq 40))
p4=$(printf 'd%.0s' $(seq 40))
floor=f5c1b9c5f2288d430d735b5d84e37a959673d823
api_job="Deploy production / API to Container Apps"
runs_path='repos/o/r/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=100'
jobs_path() { echo "repos/o/r/actions/runs/$1/jobs?filter=latest&per_page=100"; }
job_json() { # API-conclusion [web-conclusion]
  printf '{"jobs":[{"name":"Deploy production / Web to Static Web Apps","conclusion":"%s"},{"name":"%s","conclusion":"%s"}]}' "${2:-skipped}" "$api_job" "$1"
}

# main runs 14 to 11, newest first; production's API job passed on 12 and 11
# (12's web job failed, so its run is red); production is before the floor.
old_shas_fixture() {
  rm -rf "$work/gh" "$work/gh-calls" "$work/bad-call"
  gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":14,\"head_sha\":\"$p4\"},{\"id\":13,\"head_sha\":\"$p3\"},{\"id\":12,\"head_sha\":\"$p2\"},{\"id\":11,\"head_sha\":\"$p1\"}]}"
  gh_answer "$(jobs_path 14)" "$(job_json failure)"
  gh_answer "$(jobs_path 13)" "$(job_json skipped)"
  gh_answer "$(jobs_path 12)" "$(job_json success failure)"
  gh_answer "$(jobs_path 11)" "$(job_json success)"
  gh_answer "repos/o/r/compare/$floor...$p2" '{"status":"behind"}'
  gh_answer "repos/o/r/compare/$floor...main" '{"status":"behind"}'
}

# D2
old_shas_fixture
run_case "old-shas: production before the floor: the base commit alone" 0 "$s1 staging" "" bash "$script" old-shas o/r "$s1"
if grep -q develop "$work/gh-calls" 2>/dev/null; then
  echo "FAIL: old-shas: staging took a lookup, so it is not the base commit"; fails=$((fails + 1))
else
  echo "ok: old-shas: staging takes no lookup"
fi
old_shas_fixture; gh_answer "repos/o/r/compare/$floor...$p2" '{"status":"ahead"}'
run_case "old-shas: production past the floor is the newest main run whose API deploy job passed, whatever the run's own result" 0 "$s1 staging"$'\n'"$p2 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_answer "repos/o/r/compare/$floor...$p2" '{"status":"identical"}'
run_case "old-shas: production at the floor itself counts as past" 0 "$s1 staging"$'\n'"$p2 production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture
gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":12,\"head_sha\":\"$s1\"}]}"
gh_answer "repos/o/r/compare/$floor...$s1" '{"status":"ahead"}'
run_case "old-shas: production on the base commit is checked once" 0 "$s1 staging and production" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_answer "repos/o/r/compare/$floor...$p2" '{"status":"diverged"}'
run_case "old-shas: a diverged production is not past the floor" 0 "$s1 staging" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture
for id in 11 12; do gh_answer "$(jobs_path $id)" "$(job_json failure)"; done
run_case "old-shas: no production deploy found while main predates the floor is not red" 0 "$s1 staging" "" bash "$script" old-shas o/r "$s1"
old_shas_fixture
for id in 11 12; do gh_answer "$(jobs_path $id)" "$(job_json failure)"; done
gh_answer "repos/o/r/compare/$floor...main" '{"status":"ahead"}'
run_case "old-shas: no production deploy found once main is past the floor is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_drop "$runs_path"
run_case "old-shas: a failed runs read is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_drop "$(jobs_path 12)"
run_case "old-shas: a failed jobs read is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
old_shas_fixture; gh_drop "repos/o/r/compare/$floor...$p2"
run_case "old-shas: a failed compare is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
old_shas_fixture
gh_answer "$runs_path" "{\"workflow_runs\":[{\"id\":12,\"head_sha\":\"abc\"}]}"
run_case "old-shas: a run sha that is not 40 hex is red" 1 "*" "::error::" bash "$script" old-shas o/r "$s1"
run_case "old-shas: a base that is not 40 hex is usage" 2 "*" "" bash "$script" old-shas o/r abc
run_case "old-shas: a repo that is not owner/name is usage" 2 "*" "" bash "$script" old-shas 'o/r;x' "$s1"

# A rename of either job turns every migration PR red once production is past
# the floor, so the workflows are held to the name the script reads (D2).
static_ok=1
grep -qF "$api_job" "$script" || static_ok=0
[ "$(tr -d '\r' <"$here/../.github/workflows/ci.yml" | grep -c '^    name: Deploy production$')" -eq 1 ] || static_ok=0
[ "$(tr -d '\r' <"$here/../.github/workflows/deploy.yml" | grep -c '^    name: API to Container Apps$')" -eq 1 ] || static_ok=0
if [ "$static_ok" -eq 1 ]; then
  echo "ok: old-shas: the job name it reads is the workflows' own"
else
  echo "FAIL: old-shas: the job name it reads is the workflows' own"; fails=$((fails + 1))
fi

# --- readiness on a newer schema (D4) ---
# curl answers only the one URL the wait polls, and only with --max-time. Call
# n reads readyz.<n>.code/.body/.exit when present, else readyz.code/.body/.exit.
cat >"$work/bin/curl" <<'EOF'
#!/usr/bin/env bash
out="" url="" maxtime=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --max-time) maxtime=$2; shift ;;
    -o) out=$2; shift ;;
    -w) shift ;;
    -s) ;;
    *) url=$1 ;;
  esac
  shift
done
if [ -z "$maxtime" ] || [ "$url" != "http://localhost:18080/readyz" ]; then
  echo "unexpected curl call: url=$url max-time=$maxtime" >>"$STUB_DIR/bad-call"; exit 3
fi
n=$(( $(cat "$STUB_DIR/curl-calls" 2>/dev/null || echo 0) + 1 ))
echo "$n" >"$STUB_DIR/curl-calls"
pick() { # suffix
  if [ -f "$STUB_DIR/readyz.$n.$1" ]; then cat "$STUB_DIR/readyz.$n.$1"
  elif [ -f "$STUB_DIR/readyz.$1" ]; then cat "$STUB_DIR/readyz.$1"; fi
}
body=$(pick body)
[ -z "$body" ] || printf '%s' "$body" >"$out"
printf '%s' "$(pick code)"
exit "$(pick exit || true)"
EOF
chmod +x "$work/bin/curl"
[ "$(command -v curl)" = "$work/bin/curl" ] \
  || { echo "FAIL: curl on PATH is '$(command -v curl)', not the stub, so no case can run"; exit 1; }

readyz_reset() { rm -f "$work"/readyz* "$work/curl-calls"; }
readyz() { printf '%s' "$2" >"$work/readyz.$1"; } # SUFFIX VALUE
ready_body() { # VERSION DIRTY HEAD [SHA]
  printf '{"status":"ready","sha":"%s","revision":"","schemaVersion":%s,"schemaDirty":%s,"schemaHead":%s}' "${4:-$s1}" "$1" "$2" "$3"
}
export MC_POLL_SECONDS=0
rdy=http://localhost:18080

# A case that must pass gets 5 s and one that must fail 1 s, so a slow stub
# call on Windows can never carry a passing case across its deadline.
readyz_reset; readyz code 200; readyz body "$(ready_body 80 false 80)"
run_case "ready: clean and at the image's head" 0 "*" "" bash "$script" ready "$rdy" "$s1" 5
readyz_reset; readyz code 200; readyz body "$(ready_body 83 false 80)"
run_case "ready: clean and above the image's head" 0 "*" "" bash "$script" ready "$rdy" "$s1" 5
readyz_reset; readyz code 200; readyz body "$(ready_body 79 false 80)"
run_case "ready: behind the image's head" 1 "*" "did not answer ready" bash "$script" ready "$rdy" "$s1" 1
readyz_reset; readyz code 200; readyz body "$(ready_body 83 true 80)"
run_case "ready: dirty" 1 "*" "schemaDirty=true" bash "$script" ready "$rdy" "$s1" 1
readyz_reset; readyz code 200; readyz body "$(ready_body 80 false 80 "$p1")"
run_case "ready: another sha" 1 "*" "did not answer ready" bash "$script" ready "$rdy" "$s1" 1
readyz_reset; readyz code 200; readyz body "{\"status\":\"ready\",\"sha\":\"$s1\"}"
run_case "ready: no schema fields" 1 "*" "did not answer ready" bash "$script" ready "$rdy" "$s1" 1
readyz_reset; readyz 1.code 503; readyz 1.body '{"status":"unready"}'; readyz code 200; readyz body "$(ready_body 80 false 80)"
run_case "ready: unready, then ready" 0 "*" "" bash "$script" ready "$rdy" "$s1" 5
readyz_reset; readyz 1.code 000; readyz 1.exit 7; readyz code 200; readyz body "$(ready_body 80 false 80)"
run_case "ready: no answer (000, exit 7), then ready" 0 "*" "" bash "$script" ready "$rdy" "$s1" 5
run_case "ready: a timeout that is not a number is usage" 2 "*" "" bash "$script" ready "$rdy" "$s1" soon

# --- failing tests in a go test -json run (D5) ---
mkdir -p "$work/f"
ev() { printf '{"Action":"%s","Package":"%s"%s}\n' "$1" "$2" "${3:+,\"Test\":\"$3\"}"; } # ACTION PKG [TEST]
{ ev pass p TestA; ev pass p; } >"$work/f/pass.json"
{ ev pass p TestA; ev fail p TestB; ev fail p; } >"$work/f/one.json"
{ ev pass p TestA; ev fail p TestB; ev fail p TestB/case_one; ev fail p; } >"$work/f/sub.json"
{ ev pass p TestA; ev pass p; ev fail q; } >"$work/f/main.json"
sed 's/$/\r/' "$work/f/one.json" >"$work/f/crlf.json"
{ echo "not json at all"; echo "FAIL p 0.1s"; cat "$work/f/one.json"; } >"$work/f/noise.json"
{ ev pass p TestA; ev skip p TestC; } >"$work/f/skip.json"
{ ev pass p TestA; ev skip z; } >"$work/f/notests.json"
{ ev pass p; printf '{"Action":"output","Package":"p","Output":"ok\\n"}\n'; } >"$work/f/nopass.json"

run_case "failures: all passing lists nothing" 0 "" "" bash "$script" failures "$work/f/pass.json"
run_case "failures: a failing test is listed by package and name, without its package line" 0 "p TestB" "" bash "$script" failures "$work/f/one.json"
run_case "failures: a failing subtest lists itself and its parent" 0 "p TestB"$'\n'"p TestB/case_one" "" bash "$script" failures "$work/f/sub.json"
run_case "failures: a package that fails with no test failing is listed by package" 0 "q" "" bash "$script" failures "$work/f/main.json"
run_case "failures: CR LF lines read as LF" 0 "p TestB" "" bash "$script" failures "$work/f/crlf.json"
run_case "failures: a line that is not JSON is passed over" 0 "p TestB" "" bash "$script" failures "$work/f/noise.json"
run_case "failures: a skipped test is red" 1 "*" "TestC" bash "$script" failures "$work/f/skip.json"
run_case "failures: a package with no test files is not a skip" 0 "" "" bash "$script" failures "$work/f/notests.json"
run_case "failures: no test passed is red" 1 "*" "no test passed" bash "$script" failures "$work/f/nopass.json"
run_case "failures: a missing file is red" 1 "*" "::error::" bash "$script" failures "$work/f/absent.json"
run_case "failures: no file is usage" 2 "*" "" bash "$script" failures

# --- the two-release line in a PR body (D6) ---
b="$work/b"
mkdir -p "$b"
printf 'Prose.\nTwo-release change: 000082\n' >"$b/one"
printf 'Two-release change: 000082, 000083\n' >"$b/two"
printf 'Two-release change: 82\n' >"$b/short"
printf 'Prose.\r\nTwo-release change: 000082\r\nMore prose.\r\n' >"$b/crlf"
printf '   Two-release change: 000082\n' >"$b/indented"
printf 'This is not a Two-release change: 000082\n' >"$b/midline"
# The PR template's own Migration line, verbatim: it names the phrase but
# does not start with it, so it must not count (TYRE-508, D6).
printf '%s\n' '- [ ] **Migration:** CI'\''s `Migration against the serving image` job runs the image that will serve this schema. A change that cannot keep that image working ships in two releases, and this body then carries a line that starts `Two-release change:` and names every migration the PR adds (`docs/runbooks/environment-release.md`, What this order rests on). Delete this line if the PR adds no migration.' >"$b/template"
: >"$b/empty"

run_case "escape: the line names the one added migration" 0 "*" "" bash "$script" escape "$b/one" 000082
run_case "escape: two named, comma separated" 0 "*" "" bash "$script" escape "$b/two" 000082 000083
run_case "escape: one of two named" 1 "*" "000083" bash "$script" escape "$b/one" 000082 000083
run_case "escape: numbers compare as numbers" 0 "*" "" bash "$script" escape "$b/short" 000082
run_case "escape: a CR LF body" 0 "*" "" bash "$script" escape "$b/crlf" 000082
run_case "escape: leading spaces are allowed" 0 "*" "" bash "$script" escape "$b/indented" 000082
run_case "escape: the phrase mid-line is not the line" 1 "*" "000082" bash "$script" escape "$b/midline" 000082
run_case "escape: the PR template's own Migration line is not the line" 1 "*" "000082" bash "$script" escape "$b/template" 000082
run_case "escape: an empty body" 1 "*" "000082" bash "$script" escape "$b/empty" 000082
run_case "escape: no number is usage" 2 "*" "" bash "$script" escape "$b/one"

[ "$fails" -eq 0 ] || { echo "$fails migration-compat case(s) failed"; exit 1; }
echo "migration-compat: all cases pass"

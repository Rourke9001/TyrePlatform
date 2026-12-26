#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/test-helpers.sh"
launcher="$here/pipeline.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"

cat >"$work/bin/claude" <<'EOF'
#!/usr/bin/env bash
{
  printf 'argument=%s\n' "$@"
  for name in CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS MSYS2_ARG_CONV_EXCL CLAUDE_CODE_SUBAGENT_MODEL \
    CLAUDE_CODE_SUBAGENT_MODEL_FORCE CLAUDE_CODE_EFFORT_LEVEL CLAUDE_CODE_DISABLE_ADVISOR_TOOL \
    CLAUDE_CODE_SUBAGENT_EFFORT MAKEFLAGS MFLAGS MAKELEVEL CLAUDE_CODE_AUTO_COMPACT_WINDOW PG_DB; do
    printf '%s=%s\n' "$name" "${!name-unset}"
  done
} >"$STUB_DIR/called"
EOF
chmod +x "$work/bin/claude"

export STUB_DIR="$work" PATH="$work/bin:$PATH"
# make pipeline installs the push hook, and this keeps it out of the repo's own config.
export GIT_CONFIG="$work/gitconfig"
unset CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS MSYS2_ARG_CONV_EXCL CLAUDE_CODE_AUTO_COMPACT_WINDOW
require_stubs_on_path "$work/bin" claude
export CLAUDE_CODE_SUBAGENT_MODEL=haiku CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1 CLAUDE_CODE_EFFORT_LEVEL=low \
  CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1
export CLAUDE_CODE_DISABLE_ADVISOR_TOOL=0 CLAUDE_CODE_SUBAGENT_EFFORT=low
export MAKEFLAGS='s -- T=TYRE-1' MFLAGS=-s MAKELEVEL=1 PG_DB=tyre
fails=0

refused() {
  local label=$1 rc; shift
  rm -f "$work/called"
  bash "$launcher" "$@" 2>"$work/refusal"
  rc=$?
  if [ -e "$work/called" ]; then
    echo "FAIL: $label reached claude"; fails=$((fails + 1))
  elif [ "$rc" -ne 2 ]; then
    echo "FAIL: $label exited $rc, not 2"; fails=$((fails + 1))
  else
    echo "PASS: refused $label"
  fi
}

refused "no key"
refused "an empty key" ""
refused "a lowercase key" "tyre-12"
refused "a key with no number" "TYRE-"
refused "a key with a trailing word" "TYRE-12 extra"
refused "a key with a shell suffix" "TYRE-12;true"
refused "two arguments" "TYRE-12" "TYRE-13"
refused_as_repeated() {
  local label=$1 keys=$2 said="A ticket key is given twice: TYRE-12"
  refused "$label" "$keys"
  if grep -qxF "$said" "$work/refusal"; then echo "PASS: $label is told why"; else
    echo "FAIL: $label was told: $(cat "$work/refusal")"; fails=$((fails + 1)); fi
}
refused_as_repeated "an adjacent repeat" "TYRE-12 TYRE-12"
refused_as_repeated "a non-adjacent repeat" "TYRE-12 TYRE-13 TYRE-12"
refused "two spaces" "TYRE-12  TYRE-13"
refused "a trailing space" "TYRE-12 "
refused "a leading space" " TYRE-12"
refused "a comma list" "TYRE-12,TYRE-13"
refused "a leading zero" "TYRE-012"

shape() {
  local keys=$1
  local first=${keys%% *}
  printf 'argument=%s\n' --disallowedTools 'Bash(az:*)' 'Bash(terraform:*)' --model opus --effort high "/pipeline $keys"
  printf '%s\n' CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=unset 'MSYS2_ARG_CONV_EXCL=/pipeline ' \
    CLAUDE_CODE_SUBAGENT_MODEL=opus CLAUDE_CODE_SUBAGENT_MODEL_FORCE=unset CLAUDE_CODE_EFFORT_LEVEL=unset \
    CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1 CLAUDE_CODE_SUBAGENT_EFFORT=high MAKEFLAGS=unset MFLAGS=unset MAKELEVEL=unset \
    CLAUDE_CODE_AUTO_COMPACT_WINDOW=unset "PG_DB=tyre_${first#TYRE-}"
}
want=$(shape TYRE-412)
rm -f "$work/called"
if bash "$launcher" TYRE-412 && [ "$(cat "$work/called")" = "$want" ]; then
  echo "PASS: launches /pipeline TYRE-412 with the models, the flag, the path exclusion and a database of its own"
else
  echo "FAIL: launch shape was: $(cat "$work/called" 2>/dev/null || echo 'claude not called')"
  fails=$((fails + 1))
fi

launches() {
  local label=$1 key=$2 want=$3
  rm -f "$work/called"
  if bash "$launcher" "$key" && [ "$(cat "$work/called")" = "$want" ]; then
    echo "PASS: launches $label"
  else
    echo "FAIL: $label launch shape was: $(cat "$work/called" 2>/dev/null || echo 'claude not called')"
    fails=$((fails + 1))
  fi
}

want2=$(shape "TYRE-412 TYRE-413")
launches "a bundle of two keys" "TYRE-412 TYRE-413" "$want2"
launches "a key that is a prefix of another" "TYRE-1 TYRE-12" "$(shape "TYRE-1 TYRE-12")"

make_refused() {
  local label=$1 arg=$2 out
  rm -f "$work/called"
  out=$(make -s -C "$here/.." pipeline "$arg" 2>&1)
  if [ -e "$work/called" ] || [[ "$out" == *INJECTED* ]] || [[ "$out" != *usage:* ]]; then
    echo "FAIL: make pipeline did not refuse $label: $out"; fails=$((fails + 1))
  else
    echo "PASS: make pipeline refused $label"
  fi
}

make_refused "a shell suffix" 'T=TYRE-12;echo INJECTED'
make_refused "a backtick substitution" 'T=TYRE-12`echo INJECTED >&2`'
make_refused "a dollar-paren substitution" 'T=TYRE-12$$(echo INJECTED >&2)'
make_refused "a quote breakout" 'T=TYRE-12"; echo INJECTED >&2; "'
make_refused "a make function" 'T=TYRE-12$(shell echo INJECTED >&2)'
make_refused "a make info call" 'T=TYRE-12$(info INJECTED)'

rm -f "$work/called"
if make -s -C "$here/.." pipeline 'T=TYRE-412 TYRE-413' && [ "$(cat "$work/called")" = "$want2" ]; then
  echo "PASS: make pipeline launches a bundle of two keys"
else
  echo "FAIL: make pipeline bundle launch shape was: $(cat "$work/called" 2>/dev/null || echo 'claude not called')"
  fails=$((fails + 1))
fi

rm -f "$work/called"
if make -s -C "$here/.." pipeline T=TYRE-412 && [ "$(cat "$work/called")" = "$want" ]; then
  echo "PASS: make pipeline launches /pipeline TYRE-412 with the models, the flag and the path exclusion"
else
  echo "FAIL: make pipeline launch shape was: $(cat "$work/called" 2>/dev/null || echo 'claude not called')"
  fails=$((fails + 1))
fi

[ "$fails" -eq 0 ] || exit 1
echo "ALL PIPELINE LAUNCHER CASES PASSED"

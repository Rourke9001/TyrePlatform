#!/usr/bin/env bash

set -euo pipefail

refuse() {
  echo "REVIEW: failed, $1: $2"
  exit 2
}
fail() {
  echo "REVIEW: failed, $1: $2"
  exit 1
}

[ "$#" -eq 3 ] || refuse usage "bash scripts/pipeline-review.sh <state dir> <review id> <from>"
k=$2
[[ "$k" =~ ^([0-3]|gate|ci|minor|owner-[1-9][0-9]*)$ ]] || refuse usage "review id '$k' is not 0 to 3, gate, ci, minor or owner-<n>"
[ -d "$1" ] || refuse usage "state directory '$1' does not exist"
state=$(cd "$1" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
[[ "$3" =~ ^[0-9a-f]{7,40}$ ]] || refuse usage "from '$3' is not a commit sha"
from=$(git -C "$here/.." rev-parse --verify --quiet "$3^{commit}") || refuse usage "from '$3' names no commit"
head=$(git -C "$here/.." rev-parse --verify --quiet HEAD) || refuse setup "HEAD names no commit"
bound=${PIPELINE_REVIEW_TIMEOUT:-1200}
[[ "$bound" =~ ^[1-9][0-9]*$ ]] || refuse usage "PIPELINE_REVIEW_TIMEOUT '$bound' is not a number of seconds"
command -v jq >/dev/null 2>&1 || refuse setup "jq is not on PATH"

trap 'echo "REVIEW: failed, internal: line $LINENO"; exit 1' ERR

out=$state/code-review-$k.json
err=$state/code-review-$k.err
md=$state/code-review-$k.md
rm -f "$md"
cd "$here/.."

export CLAUDE_CODE_SUBAGENT_MODEL=opus
export CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1
allowed=(--allowedTools Read Grep Glob Agent Skill
  'Bash(git diff:*)' 'Bash(git log:*)' 'Bash(git show:*)' 'Bash(git blame:*)'
  'Bash(git grep:*)' 'Bash(git ls-files:*)' 'Bash(git rev-parse:*)'
  'Bash(git merge-base:*)' 'Bash(git rev-list:*)' 'Bash(git status:*)'
  'Bash(rg:*)' 'Bash(grep:*)' 'Bash(fd:*)'
  'Bash(cat:*)' 'Bash(head:*)' 'Bash(tail:*)' 'Bash(sed -n:*)' 'Bash(wc:*)'
  'Bash(ls:*)')
rc=0
start=$SECONDS

MSYS2_ARG_CONV_EXCL='/code-review' timeout -k 60 "$bound" \
  claude -p "${allowed[@]}" --model opus --output-format json \
  "/code-review high --max-findings default --include-pre-existing $from...$head" \
  >"$out" 2>"$err" </dev/null || rc=$?

# jq ends its lines with CR LF on Windows.
jq_text() { jq -r "$@" 2>/dev/null | tr -d '\r'; }
one_object() { jq -se 'length == 1 and (.[0] | type) == "object"' "$out" >/dev/null 2>&1; }
status_detail() {
  local v
  v=$(jq_text '"type \(.type), subtype \(.subtype), is_error \(.is_error), result \(
    if (.result | type) == "string" and .result != "" then (.result | split("\n")[0]) else "none" end)"' \
    "$out") || v="unreadable"
  echo "$v"
}

if { [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ]; } && [ $((SECONDS - start)) -ge "$bound" ]; then
  fail timeout "no result within $bound s"
fi
if [ "$rc" -ne 0 ]; then
  detail="claude exited $rc, stderr in $err"
  if one_object; then detail="$detail; $(status_detail)"; fi
  fail exit "$detail"
fi
if ! one_object; then
  bytes=$(wc -c <"$out")
  fail json "stdout is not one JSON object, ${bytes//[[:space:]]/} bytes in $out"
fi
if ! jq -e '.type == "result" and .subtype == "success" and .is_error == false' "$out" >/dev/null 2>&1; then
  fail status "$(status_detail)"
fi
if ! jq -e '.permission_denials == []' "$out" >/dev/null 2>&1; then
  v=$(jq_text 'if (.permission_denials | type) == "array"
    then [.permission_denials[] | (.tool_name? // "unknown") | tostring] | join(", ")
    else (.permission_denials | tojson) end' "$out") || v="unreadable"
  fail denials "$v"
fi
keys=$(jq_text 'if (.modelUsage | type) == "object" then (.modelUsage | keys | join(" ")) else "" end' "$out") || keys=""
if ! jq -e '(.modelUsage | type) == "object"
  and (.modelUsage | keys | any(startswith("claude-opus")))
  and (.modelUsage | keys | all(startswith("claude-opus") or startswith("claude-haiku")))' "$out" >/dev/null 2>&1; then
  fail model "modelUsage keys ${keys:-none}"
fi

text=$(jq_text 'if (.result | type) == "string" then .result else "" end' "$out") || text=""
open=$'^```json[ \t]*$'
shut=$'^```[ \t]*$'
mark=$'^([ \t>]|[-+*][ \t]|[0-9]{1,9}[.)][ \t])*(`{3,}|~{3,})'
marker="starts with a code fence marker after any indent, quote or list markers"
position=before
ln=0
at=0
to=0
block=""
while IFS= read -r line; do
  ln=$((ln + 1))
  if [[ "$line" =~ $mark ]]; then
    if [ "$position" = before ] && [[ "$line" =~ $open ]]; then
      position=inside
      at=$ln
      continue
    fi
    if [ "$position" = inside ] && [[ "$line" =~ $shut ]]; then
      position=after
      to=$ln
      continue
    fi
    [ "$position" != before ] || fail findings "line $ln of the result $marker, and is not a \`\`\`json line at the margin"
    [ "$position" != inside ] || fail findings "line $ln of the result $marker, and is not a \`\`\` line at the margin to close the \`\`\`json block that opens at line $at"
    fail findings "line $ln of the result $marker, and follows the \`\`\`json block at lines $at to $to"
  fi
  if [ "$position" = inside ]; then block+="$line"$'\n'; fi
done <<<"$text"
[ "$position" != before ] || fail findings "no line of the result is \`\`\`json at the margin"
[ "$position" = after ] || fail findings "no \`\`\` line at the margin closes the \`\`\`json block that opens at line $at"
jq -se 'length == 1 and (.[0] | type) == "array"' <<<"$block" >/dev/null 2>&1 ||
  fail findings "the fenced block is not a JSON array"
bad=$(jq_text 'to_entries | map(select(.value
  | (type != "object") or ((.file | type) != "string") or .file == "")) | .[0].key // empty' <<<"$block") || bad=""
[ -z "$bad" ] || fail findings "element $bad has no file"
count=$(jq_text 'length' <<<"$block") || count=0

printf '%s\n' "$text" >"$md"
echo "REVIEW: ok, $md, models $keys, findings $count"

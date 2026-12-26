#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
guard="$here/deploy-guard.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/home" "$work/tags"

export HOME="$work/home" XDG_CONFIG_HOME="$work/home" GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=guard GIT_AUTHOR_EMAIL=guard@example.test
export GIT_COMMITTER_NAME=guard GIT_COMMITTER_EMAIL=guard@example.test

cat >"$work/bin/docker" <<'EOF'
#!/usr/bin/env bash
if ! { [ "$#" -eq 6 ] && [ "$1 $2 $3" = "buildx imagetools inspect" ] \
       && [ "$5" = --format ] && [ "$6" = '{{.Manifest.Digest}}' ]; }; then
  echo "unexpected docker call: $*" >>"$STUB_DIR/bad-call"; exit 3
fi
# A directory per repository: a ':' cannot be in a Windows file name.
case "$4" in
  cr.example.test/tyre-api:* | cr.example.test/tyre-migrate:*)
    ref=${4#cr.example.test/} repo=${ref%%:*} tag=${ref#*:} ;;
  *) echo "docker read the wrong repository: $4" >>"$STUB_DIR/bad-call"; exit 3 ;;
esac
[ -f "$STUB_DIR/tags/$repo/$tag" ] || { echo "ERROR: $4: not found" >&2; exit 1; }
printf '%s' "$(cat "$STUB_DIR/tags/$repo/$tag")"
EOF
chmod +x "$work/bin/docker"

cat >"$work/bin/az" <<'EOF'
#!/usr/bin/env bash
if [ "$*" != "containerapp show -g rg-test -n ca-test --query properties.template.containers[0].image -o tsv" ]; then
  echo "unexpected az call: $*" >>"$STUB_DIR/bad-call"; exit 3
fi
[ -f "$STUB_DIR/serving" ] || { echo "ERROR: (ResourceNotFound) ca-test" >&2; exit 1; }
cat "$STUB_DIR/serving"
EOF
chmod +x "$work/bin/az"
export STUB_DIR="$work" PATH="$work/bin:$PATH"
for c in docker az; do
  [ "$(command -v "$c")" = "$work/bin/$c" ] \
    || { echo "FAIL: $c on PATH is '$(command -v "$c")', not the stub, so no case can run"; exit 1; }
done

git init -q --bare -b develop "$work/origin.git"
git init -q -b develop "$work/seed"
git -C "$work/seed" remote add origin "$work/origin.git"
commit() { git -C "$work/seed" commit -q --allow-empty -m "$1" && git -C "$work/seed" rev-parse HEAD; }
old_commit=$(commit old_commit)
promoted_commit=$(commit promoted_commit)
git -C "$work/seed" push -q origin HEAD:refs/heads/develop HEAD:refs/heads/main
develop_head=$(commit develop_head)
git -C "$work/seed" push -q origin HEAD:refs/heads/develop
git -C "$work/seed" checkout -q --detach "$promoted_commit"
main_only_commit=$(commit main_only_commit)
set_main() { git -C "$work/seed" push -q --force origin "$1:refs/heads/main"; }

git clone -q "$work/origin.git" "$work/full"

p=$(cd "$work/origin.git" && { pwd -W 2>/dev/null || pwd; })
case "$p" in
  [A-Za-z]:*) url="file:///$p" ;;
  *) url="file://$p" ;;
esac
git clone -q --depth 1 "$url" "$work/shallow"
[ "$(git -C "$work/shallow" rev-parse --is-shallow-repository)" = true ] \
  || { echo "FAIL: setup: the shallow clone is not shallow, so its case would prove nothing"; exit 1; }

git clone -q "$work/origin.git" "$work/cut"
git -C "$work/cut" remote set-url origin "$work/missing.git"

fails=0

case_in() {
  local dir=$1 name=$2 want=$3 frag=$4 out got why=""
  shift 4
  rm -f "$work/bad-call"
  out=$(cd "$dir" && bash "$guard" "$@" 2>&1)
  got=$?
  if [ -e "$work/bad-call" ]; then
    why=$(cat "$work/bad-call")
  elif [ "$got" -ne "$want" ]; then
    why="exit $got, wanted $want"
  elif [ "$want" -eq 1 ]; then
    [[ "$out" == *"::error::"* ]] || why="no ::error:: line"
    [[ "$out" == *"$frag"* ]] || why="${why:+$why; }no '$frag'"
  elif [ "$want" -eq 2 ]; then
    [[ "$out" == *"usage:"* ]] || why="no usage line"
  else
    [[ "$out" != *"::error::"* ]] || why="admitted with an ::error:: line"
  fi
  if [ -n "$why" ]; then
    echo "FAIL: $name ($why)"
    printf '%s\n' "$out" | sed 's/^/    /'
    fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}
case_run() { case_in "$work/full" "$@"; }

unknown=0123456789abcdef0123456789abcdef01234567
upper=ABCDE01234ABCDE01234ABCDE01234ABCDE01234

set_main "$promoted_commit"
case_run "staging deploys from develop" 0 - commit staging refs/heads/develop "$develop_head" 1
case_run "staging refuses main" 1 "deploys only from" commit staging refs/heads/main "$promoted_commit" 1
case_run "production refuses develop" 1 "deploys only from" commit prod refs/heads/develop "$develop_head" 1
case_run "an unknown target is refused" 1 "unknown target" commit qa refs/heads/develop "$develop_head" 1
case_run "a tag named main is refused" 1 "deploys only from branch" commit prod refs/tags/main "$promoted_commit" 1

case_run "production deploys a develop commit" 0 - commit prod refs/heads/main "$promoted_commit" 1
set_main "$main_only_commit"
case_run "production refuses a commit authored on main" 1 "not an ancestor of origin/develop" commit prod refs/heads/main "$main_only_commit" 1
case_run "production refuses a rollback dispatched from a commit authored on main" 1 "not an ancestor of origin/develop" commit prod refs/heads/main "$main_only_commit" 1 "$old_commit"

set_main "$promoted_commit"
case_run "a re-run of a commit no longer at develop's head is refused" 1 "A re-run never moves an environment back" commit staging refs/heads/develop "$promoted_commit" 2
case_run "a first attempt of that same commit deploys" 0 - commit staging refs/heads/develop "$promoted_commit" 1
case_run "a re-run at the head deploys" 0 - commit staging refs/heads/develop "$develop_head" 2
case_run "a production re-run at main's head deploys" 0 - commit prod refs/heads/main "$promoted_commit" 2
set_main "$develop_head"
case_run "a production re-run behind main is refused" 1 "A re-run never moves an environment back" commit prod refs/heads/main "$promoted_commit" 2
case_run "a re-run of a rollback dispatch at main's head deploys" 0 - commit prod refs/heads/main "$develop_head" 2 "$old_commit"
case_run "a re-run of a rollback dispatch behind main is refused" 1 "A re-run never moves an environment back" commit prod refs/heads/main "$promoted_commit" 2 "$old_commit"

set_main "$develop_head"
case_run "production rolls back to a commit on main" 0 - commit prod refs/heads/main "$develop_head" 1 "$old_commit"
set_main "$promoted_commit"
case_run "production refuses a rollback main never had" 1 "not an ancestor of origin/main" commit prod refs/heads/main "$promoted_commit" 1 "$develop_head"
case_run "production refuses a rollback to an unknown commit" 1 "not an ancestor of origin/main" commit prod refs/heads/main "$promoted_commit" 1 "$unknown"
case_run "a short rollback sha is refused" 1 "full 40-character lower-case commit SHA" commit staging refs/heads/develop "$develop_head" 1 "${old_commit:0:7}"
case_run "an upper-case rollback sha is refused" 1 "full 40-character lower-case commit SHA" commit staging refs/heads/develop "$develop_head" 1 "$upper"
case_run "staging rolls back to any well-formed commit" 0 - commit staging refs/heads/develop "$develop_head" 1 "$old_commit"

set_main "$promoted_commit"
case_in "$work/shallow" "a shallow checkout is refused" 1 "fetch-depth: 0" commit staging refs/heads/develop "$develop_head" 1
case_in "$work/cut" "an unreachable origin is refused" 1 "cannot read origin" commit staging refs/heads/develop "$develop_head" 1
case_run "a missing argument is usage" 2 - commit staging refs/heads/develop "$develop_head"
case_run "no subcommand is usage" 2 -

img=$unknown
d1=sha256:$(printf 'a%.0s' $(seq 64))
d2=sha256:$(printf 'b%.0s' $(seq 64))
tags() {
  rm -rf "$work/tags"; mkdir -p "$work/tags/tyre-api" "$work/tags/tyre-migrate"
  while [ "$#" -ge 2 ]; do printf '%s' "$2" >"$work/tags/${1%%:*}/${1#*:}"; shift 2; done
}
pin=$work/pin
pinned() {
  local got=""
  [ -f "$pin" ] && got=$(cat "$pin")
  if [ "$got" = "$2" ]; then echo "ok: $1"; else echo "FAIL: $1 (pin is '$got', wanted '$2')"; fails=$((fails + 1)); fi
  rm -f "$pin"
}
tags "tyre-api:$img" "$d1" "tyre-api:$img-staging-passed" "$d1"
case_run "an image with staging's matching record deploys" 0 - image cr.example.test tyre-api "$img" "$pin"
pinned "the admitted image is pinned by its digest" "cr.example.test/tyre-api@$d1"
tags
case_run "an image with no tag is refused" 1 "is not in cr.example.test" image cr.example.test tyre-api "$img" "$pin"
tags "tyre-api:$img" "$d1"
case_run "a production rollback image with no staging record is refused" 1 "staging never passed" image cr.example.test tyre-api "$img" "$pin"
tags "tyre-api:$img" "$d1" "tyre-api:$img-staging-passed" "$d2"
case_run "a record whose digest differs from the tag's is refused" 1 "does not match staging's record" image cr.example.test tyre-api "$img" "$pin"
pinned "a refused image is not pinned" ""
tags "tyre-api:$img" "" "tyre-api:$img-staging-passed" ""
case_run "an empty digest is refused" 1 "no digest" image cr.example.test tyre-api "$img" "$pin"
case_run "image usage" 2 - image cr.example.test tyre-api "$img"

tags "tyre-migrate:$img" "$d1" "tyre-migrate:$img-staging-passed" "$d1"
case_run "tyre-migrate with its matching record deploys" 0 - image cr.example.test tyre-migrate "$img" "$pin"
pinned "the admitted migrate image is pinned by its digest" "cr.example.test/tyre-migrate@$d1"
tags "tyre-migrate:$img" "$d1"
case_run "tyre-migrate without its record is refused" 1 "staging never passed tyre-migrate" image cr.example.test tyre-migrate "$img" "$pin"
tags "tyre-api:$img" "$d1" "tyre-api:$img-staging-passed" "$d1" "tyre-migrate:$img" "$d1"
case_run "the API's record does not admit tyre-migrate" 1 "staging never passed tyre-migrate" image cr.example.test tyre-migrate "$img" "$pin"
pinned "a migrate image without its record is not pinned" ""
case_run "an unknown repository is refused" 1 "unknown repository" image cr.example.test tyre-web "$img" "$pin"

serve() { rm -f "$work/serving"; [ "$#" -eq 0 ] || printf '%s\n' "$1" >"$work/serving"; }
serve "cr.example.test/tyre-api:$img"
case_run "staging running the image records it" 0 - serving rg-test ca-test cr.example.test "$img"
serve "cr.example.test/tyre-api:$old_commit"
case_run "staging rolled back since the api job is refused" 1 "the smoke proved nothing" serving rg-test ca-test cr.example.test "$img"
serve "cr.example.test/tyre-api:$img-staging-passed"
case_run "an image that only starts with the tag is refused" 1 "the smoke proved nothing" serving rg-test ca-test cr.example.test "$img"
serve
case_run "an app that cannot be read is refused" 1 "cannot read ca-test" serving rg-test ca-test cr.example.test "$img"
case_run "a short image sha is refused" 1 "full 40-character lower-case commit SHA" serving rg-test ca-test cr.example.test "${img:0:7}"
case_run "serving usage" 2 - serving rg-test ca-test cr.example.test

[ "$fails" -eq 0 ] || { echo "$fails deploy-guard case(s) failed"; exit 1; }
echo "deploy-guard: all cases pass"

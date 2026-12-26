# Sourced by the tests of our own scripts.

# Ends the test unless each name runs its stub in the folder, so that no case
# can reach a real, signed-in az or gh.
require_stubs_on_path() {
  local folder=$1 name found
  shift
  for name in "$@"; do
    found=$(command -v "$name") || found=""
    if [ "$found" != "$folder/$name" ]; then
      echo "FAIL: $name on PATH is '$found', not the stub in $folder, so no case can run"
      exit 1
    fi
  done
}

# Puts a date in the folder whose clock is 1000000 and the number in the file,
# such as how many answers a wait has had. A timeout then never depends on how
# fast this machine starts programs.
stub_clock() {
  local folder=$1 file=$2
  cat >"$folder/date" <<EOF
#!/usr/bin/env bash
[ "\$*" = +%s ] || { echo "unexpected date call: \$*" >&2; exit 2; }
echo \$((1000000 + \$(cat "$file" 2>/dev/null || echo 0)))
EOF
  chmod +x "$folder/date"
}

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

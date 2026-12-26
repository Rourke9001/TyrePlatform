# Sourced by the scripts that judge an API's /readyz answer.

read_readyz() {
  local field
  mapfile -t field < <(jq -rs '
    (if length == 1 and (.[0] | type) == "object" then .[0] else {} end) as $body
    | ("sha", "revision" | $body[.] | if type == "string" then gsub("[[:cntrl:]]"; " ") else "" end),
      ("schemaVersion", "schemaDirty", "schemaHead" | . as $name | if $body | has($name) then $body[$name] | tojson else "" end)
  ' "$1" 2>/dev/null | tr -d '\r')
  ready_sha=${field[0]:-} ready_revision=${field[1]:-}
  schema_version=${field[2]:-} schema_dirty=${field[3]:-} schema_head=${field[4]:-}
}

# deploy wants the database exactly at the image's head, rollback at or above
# it. Prints yes, no_match, unreadable or unreported.
schema_verdict() {
  if [ -z "$schema_version$schema_dirty$schema_head" ]; then
    echo unreported
  elif ! [[ "$schema_version $schema_head $schema_dirty" =~ ^[0-9]+\ [0-9]+\ (true|false)$ ]]; then
    echo unreadable
  elif [ "$schema_dirty" = false ] && {
    [ "$schema_version" -eq "$schema_head" ] || { [ "$1" = rollback ] && [ "$schema_version" -gt "$schema_head" ]; }
  }; then
    echo yes
  else
    echo no_match
  fi
}

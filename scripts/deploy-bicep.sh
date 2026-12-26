#!/usr/bin/env bash
set -euo pipefail
[ "$#" -eq 1 ] || { echo "usage: $0 DOCKERFILE" >&2; exit 2; }

version=$(sed -nE 's#.*/bicep/releases/download/([^/]+)/.*#\1#p' "$1")
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] \
  || { echo "::error::$1 names no single Bicep release (found '${version//$'\n'/ }'), so none is installed" >&2; exit 1; }
az config set bicep.use_binary_from_path=false
az bicep install --version "$version"

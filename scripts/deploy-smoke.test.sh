#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
. "$here/test-helpers.sh"
smoke="$here/deploy-smoke.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"

WEB=https://web.smoke.test
API=https://api.smoke.test
OTHER=https://deploy-smoke.invalid
CSP="default-src 'self'; connect-src 'self' $API https://ciam.smoke.test; frame-ancestors 'none'"

cat >"$work/swa.json" <<EOF
{
  "navigationFallback": { "rewrite": "/index.html" },
  "globalHeaders": {
    "Content-Security-Policy": "$CSP",
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
    "Permissions-Policy": "camera=(), geolocation=()"
  }
}
EOF

cat >"$work/answer-path.sh" <<'EOF'
answer_path() {
  local key="$1 $2 $3"
  path="$STUB_DIR/t/${key//[^A-Za-z0-9.-]/_}"
}
EOF
export STUB_DIR="$work"
. "$work/answer-path.sh"

cat >"$work/bin/curl" <<'EOF'
#!/usr/bin/env bash
[[ " $* " == *" --max-time "* ]] || { echo "curl without --max-time" >>"$STUB_DIR/unexpected"; exit 3; }
method=GET url="" origin="" headers="" body="" format=""
while [ $# -gt 0 ]; do
  case "$1" in
    -X) method=$2; shift 2 ;;
    -H) case "$2" in [Oo]rigin:*) origin=${2#*: } ;; esac; shift 2 ;;
    -D) headers=$2; shift 2 ;;
    -o) body=$2; shift 2 ;;
    -w) format=$2; shift 2 ;;
    --max-time) shift 2 ;;
    -L|--location) echo "curl follows redirects" >>"$STUB_DIR/unexpected"; exit 3 ;;
    https://*) url=$1; shift ;;
    *) shift ;;
  esac
done
[ "$format" = '%{http_code}' ] || { echo "curl without -w %{http_code}" >>"$STUB_DIR/unexpected"; exit 3; }
. "$STUB_DIR/answer-path.sh"
answer_path "$method" "$url" "$origin"
[ -e "$path.code" ] || { echo "no answer for $method $url Origin=$origin" >>"$STUB_DIR/unexpected"; exit 3; }
n=0
[ ! -e "$path.calls" ] || read -r n <"$path.calls"
n=$((n + 1))
echo "$n" >"$path.calls"
if [ "$n" -eq 1 ] && [ -e "$path.first.code" ]; then
  read -r code <"$path.first.code"
  read -r status <"$path.first.exit"
  printf '%s' "$code"
  exit "$status"
fi
read -r code <"$path.code"
read -r status <"$path.exit"
if [ -n "$headers" ]; then
  {
    printf 'HTTP/2 %s\r\n' "$code"
    while IFS= read -r line; do printf '%s\r\n' "$line"; done <"$path.headers"
    printf '\r\n'
  } >"$headers"
fi
src="$path.body"
[ "$n" -ne 1 ] || [ ! -e "$path.first.body" ] || src="$path.first.body"
[ -z "$body" ] || cat "$src" >"$body"
printf '%s' "$code"
exit "$status"
EOF
chmod +x "$work/bin/curl"
export PATH="$work/bin:$PATH" SMOKE_TRIES=2 SMOKE_POLL_SECONDS=0
require_stubs_on_path "$work/bin" curl

answer() {
  local method=$1 url=$2 origin=$3 code=$4 headers=$5 body=$6 curl_exit=${7:-0} path
  answer_path "$method" "$url" "$origin"
  echo "$code" >"$path.code"
  printf '%s\n' "${headers//$'\n\n'/$'\n'}" >"$path.headers"
  printf '%s' "$body" >"$path.body"
  echo "$curl_exit" >"$path.exit"
}

first_call_answer() {
  local method=$1 url=$2 origin=$3 code=$4 curl_exit=$5 path
  answer_path "$method" "$url" "$origin"
  echo "$code" >"$path.first.code"
  echo "$curl_exit" >"$path.first.exit"
}

first_call_body() {
  local method=$1 url=$2 origin=$3 body=$4 path
  answer_path "$method" "$url" "$origin"
  printf '%s' "$body" >"$path.first.body"
}

INDEX='<!doctype html><title>Tyre Platform</title>'
HSTS="Strict-Transport-Security: max-age=63072000; includeSubDomains"
WEB_HEADERS="content-type: text/html
Content-Security-Policy: $CSP
$HSTS
permissions-policy: camera=(), geolocation=()"
API_SECURITY="strict-transport-security: max-age=63072000; includeSubDomains
x-content-type-options: nosniff
x-frame-options: DENY
referrer-policy: no-referrer
content-security-policy: default-src 'none'; frame-ancestors 'none'"
REFUSED='{"code":"unauthorized","message":"the request names no one"}'

mkdir "$work/t"
answer GET "$WEB/" "" 200 "$WEB_HEADERS" "$INDEX"
answer GET "$WEB/fleet/tyres?smoke=1" "" 200 "$WEB_HEADERS" "$INDEX"
answer GET "$WEB/assets/deploy-smoke-missing.js" "" 404 "content-type: text/html" "not found"
answer GET "$WEB/config.json" "" 200 "content-type: application/json
Cache-Control: no-cache" "{\"apiOrigin\":\"$API\"}"
answer GET "$WEB/manifest.webmanifest" "" 200 "content-type: application/manifest+json" '{"name":"Tyre Track"}'
answer OPTIONS "$API/api/org/branding" "$WEB" 204 "$API_SECURITY
access-control-allow-origin: $WEB
access-control-allow-methods: GET, POST, PATCH
access-control-allow-headers: Authorization, Content-Type
access-control-max-age: 7200
vary: Origin" ""
answer GET "$API/api/org/branding" "$WEB" 401 "content-type: application/json
$API_SECURITY
access-control-allow-origin: $WEB
vary: Origin" "$REFUSED"
answer GET "$API/api/org/branding" "$OTHER" 401 "content-type: application/json
$API_SECURITY
vary: Origin" "$REFUSED"
mv "$work/t" "$work/control"

control() {
  rm -rf "$work/t" "$work/unexpected"
  cp -r "$work/control" "$work/t"
}

fails=0
expect() {
  local name=$1 want_exit=$2 want_error=${3:-}
  bash "$smoke" "$WEB" "$API" "$work/swa.json" >"$work/out" 2>&1
  local got=$?
  if [ -s "$work/unexpected" ]; then
    echo "FAIL: $name (an unexpected curl: $(head -1 "$work/unexpected"))"; fails=$((fails + 1))
  elif [ "$got" -ne "$want_exit" ]; then
    echo "FAIL: $name (exit $got, wanted $want_exit)"; sed 's/^/    /' "$work/out"; fails=$((fails + 1))
  elif [ -n "$want_error" ] && [ "$(sed -n '/^::error::/,$p' "$work/out")" != "::error::$want_error" ]; then
    echo "FAIL: $name (wanted ::error::$want_error)"; sed 's/^/    /' "$work/out"; fails=$((fails + 1))
  else
    echo "ok: $name"
  fi
}

control; expect "control: both origins answer as deployed" 0

control; first_call_answer OPTIONS "$API/api/org/branding" "$WEB" 000 28
expect "cold start: the API's first preflight gets no answer, then the right one" 0

control; answer GET "$WEB/" "" 200 "$HSTS
permissions-policy: camera=(), geolocation=()" "$INDEX"
expect "the web origin sends no CSP" 1

control; answer GET "$WEB/" "" 200 "Content-Security-Policy: ${CSP/$API/https://api-other.smoke.test}
$HSTS
permissions-policy: camera=(), geolocation=()" "$INDEX"
expect "the CSP names another API origin" 1

control; answer GET "$WEB/" "" 200 "Content-Security-Policy: $CSP
$HSTS" "$INDEX"
expect "the web origin sends no Permissions-Policy" 1

control; answer GET "$WEB/" "" 200 "$WEB_HEADERS
strict-transport-security: max-age=31536000" "$INDEX"
expect "Strict-Transport-Security sent twice" 1

control; answer GET "$WEB/fleet/tyres?smoke=1" "" 404 "content-type: text/html" "not found"
expect "the deep link 404s" 1

control; answer GET "$WEB/fleet/tyres?smoke=1" "" 200 "$WEB_HEADERS" "<!doctype html><title>Something else</title>"
expect "the deep link answers another body" 1

control; answer GET "$WEB/fleet/tyres?smoke=1" "" 200 "$HSTS
permissions-policy: camera=(), geolocation=()" "$INDEX"
expect "the deep link sends no CSP" 1

control; first_call_body GET "$WEB/" "" '<!doctype html><title>Tyre Platform, the build before</title>'
expect "/ changes between the headers check and the deep link's" 0

control; answer GET "$WEB/assets/deploy-smoke-missing.js" "" 200 "content-type: text/html" "$INDEX"
expect "a missing asset answers 200" 1

control; answer GET "$WEB/config.json" "" 404 "content-type: text/html" "not found"
expect "config.json 404s" 1

control; answer GET "$WEB/config.json" "" 200 "Cache-Control: no-cache" '{"apiOrigin":"https://api-other.smoke.test"}'
expect "config.json names another API origin" 1

control; answer GET "$WEB/config.json" "" 200 "content-type: application/json" "{\"apiOrigin\":\"$API\"}"
expect "config.json without Cache-Control: no-cache" 1

control; answer GET "$WEB/manifest.webmanifest" "" 200 "content-type: application/manifest+json; charset=utf-8" '{"name":"Tyre Track"}'
expect "the manifest's type carries a parameter" 0

control; answer GET "$WEB/manifest.webmanifest" "" 200 "content-type: application/octet-stream" '{"name":"Tyre Track"}'
expect "the manifest is served as a download" 1

control; answer GET "$WEB/manifest.webmanifest" "" 200 "content-type: text/html" "$INDEX"
expect "the manifest is answered with the app" 1

control; answer GET "$WEB/manifest.webmanifest" "" 404 "content-type: text/html" "not found"
expect "the manifest 404s" 1

control; answer GET "$WEB/manifest.webmanifest" "" 200 "content-type: application/manifest+json
Content-Type: application/json" '{"name":"Tyre Track"}'
expect "the manifest's content-type sent twice" 1 \
  "the web-app manifest is served as JSON: content-type sent 2 times: application/manifest+json application/json"

control; answer GET "$WEB/manifest.webmanifest" "" 200 "cache-control: no-cache" '{"name":"Tyre Track"}'
expect "the manifest has no content-type" 1 "the web-app manifest is served as JSON: no content-type"

control; answer OPTIONS "$API/api/org/branding" "$WEB" 401 "$API_SECURITY" "$REFUSED"
expect "the preflight 401s" 1

control; answer OPTIONS "$API/api/org/branding" "$WEB" 204 "$API_SECURITY
access-control-allow-headers: Authorization, Content-Type" ""
expect "a 204 preflight without Allow-Origin" 1

control; answer OPTIONS "$API/api/org/branding" "$WEB" 204 "$API_SECURITY
access-control-allow-origin: $WEB
access-control-allow-headers: Content-Type" ""
expect "a 204 preflight that does not allow authorization" 1

control; answer GET "$API/api/org/branding" "$WEB" 200 "$API_SECURITY
access-control-allow-origin: $WEB" '{"displayName":"x"}'
expect "the refusal answers 200" 1

control; answer GET "$API/api/org/branding" "$WEB" 401 "$API_SECURITY" "$REFUSED"
expect "the refusal has no Allow-Origin" 1

control; answer GET "$API/api/org/branding" "$WEB" 401 "${API_SECURITY/x-frame-options: DENY/}
access-control-allow-origin: $WEB" "$REFUSED"
expect "the refusal has no X-Frame-Options" 1

control; answer GET "$API/api/org/branding" "$WEB" 503 "$API_SECURITY
access-control-allow-origin: $WEB" '{"code":"auth_unavailable","message":"sign-in is not configured"}'
expect "the refusal is 503 auth_unavailable" 1

control; answer GET "$API/api/org/branding" "$OTHER" 401 "$API_SECURITY
access-control-allow-origin: $OTHER" "$REFUSED"
expect "another origin is allowed (a reflected Origin)" 1

[ "$fails" -eq 0 ] || { echo "$fails deploy-smoke case(s) failed"; exit 1; }
echo "deploy-smoke: all cases pass"

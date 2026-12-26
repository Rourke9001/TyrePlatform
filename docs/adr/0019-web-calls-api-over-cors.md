# ADR-0019: The web calls the API at its own origin, over CORS

- **Status:** Accepted
- **Date:** 2026-10-16

## Decision

- The web calls the API at the Container App's own address. The API allows that one web
  origin over CORS.
- **Go alone answers CORS,** ahead of sign-in and the rate limits, and on refusals too. The
  Container Apps CORS setting stays empty.
- **The allowed origin is exact.** The app template takes it from the Static Web App
  resource. With none set, the API sends no CORS headers, which suits local work behind
  Vite's proxy.
- **The web reads the API's address from `/config.json`,** which the deploy writes, so one
  bundle serves both environments (ADR-0017).
- **The web's security headers** are in `web/staticwebapp.config.json`. The deploy fills in
  the API's address.

## Why

The nearest other choice was to link the API to the Static Web App, so that both share one
address. It lost on five points:

- a linked app takes only proxied traffic, and the deploy's gate calls the API directly;
- Microsoft does not say whether the `Authorization` header reaches the API;
- users report that the proxy hides the caller's address, which would put every caller
  under one rate limit;
- the proxy has no South African region, so personal data would leave the country;
- a linked app can never go back to the free plan.

Sharing an address would gain nothing, because sign-in uses a bearer token and no cookie.

Three details look wrong and are right:

- **Refusals carry the CORS headers.** Without them the web sees a network error in place of
  a 401 or a 429.
- **A browser may keep a preflight answer for 7200 seconds,** because Chromium uses no more
  than that.
- **Inline styles are allowed and inline scripts are not.** The app writes its theme into a
  `<style>` element as it starts, and a fixed header cannot carry a nonce.

## What this rules out

- CORS set in Azure as well as in Go. Browsers refuse a response with two
  `Access-Control-Allow-Origin` headers.
- A wildcard or pattern for the origin, and cookies for sign-in.
- Images, fonts or styles from a `data:` URL or another origin. The content policy blocks
  them. `vite dev` sends no such policy, so only `make web-production` or staging can show
  a block. A fleet's logo has to come from the web's own origin, or the policy has to
  change first.
- The device's camera and location through browser APIs, until `Permissions-Policy` allows
  them.
- A proxy in front of the API without raising `TRUSTED_PROXY_HOPS`. The API would take the
  proxy's address for every caller's.

A custom domain changes both origins, the content policy and the sign-in redirect addresses
together.

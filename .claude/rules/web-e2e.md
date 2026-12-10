---
paths:
  - 'web/e2e/**'
  - 'web/playwright*.config.ts'
---

# Browser tests (e2e/)

`e2e/` holds Playwright specs; vitest never runs them (excluded in
vite.config.ts) and they never mock — they drive the real dev stack in
headless browsers. One exception: the `auth` project stubs the identity
provider with `page.route` and, on `/api`, swaps the bearer for the Sandbox dev
headers or answers 401 itself where a case needs one, such as a call with no
bearer or a refused submit (`e2e/idp.ts`; spec section 7 of
`docs/superpowers/specs/2026-09-30-b9-sign-in-design.md`), because the provider
cannot be reached from CI and the Go half of sign-in is proved by its own tests
(TYRE-317). Six projects:
`bac-setup` (Desktop Chrome, `bacTasks.setup.ts` only, which plants BAC's
standing task on HORSE, due 2099-12-31, through the API before any project
reads BAC, since a driver's capture opens only from a task, TYRE-319),
`bac-readonly` (Desktop Chrome, `dashboard.spec.ts` only, the web leg of the
three-way agreement, which `android` depends on so no BAC write races a BAC
read), `chromium` at a desktop viewport, `android` (Pixel 7), `ios` (iPhone 14,
WebKit) and `auth` (Pixel 7, `auth.spec.ts` only). The capture app is judged
at phone dimensions, so `reach.spec.ts` runs on the
three device projects and `capture.spec.ts` on `android` alone — FR-INS-038's
duplicate window is tenant state in one shared database, and the same vehicle
submitted from a second project is refused by the first.

**A green `make e2e` says nothing about the capture target.** The M2
airplane-mode run was performed against **emulated** evidence — the Pixel 7
project with `setOffline(true)`, no real handset — and Playwright taps as fast
as the browser accepts. **NFR-USE-001's three minutes and NFR-USE-001a's seven
remain unmeasured**; measuring them takes a trained driver on a real phone,
with gloves, in the sun. What these specs do establish is that the flow completes offline, syncs
on reconnect, and files every reading against the unit that owns the position.

Run with `make e2e`, which reseeds and requires `make api-run` in another
terminal; CI's "Browser smoke" job builds that stack itself on every PR. The
reseed is not optional: `capture.spec.ts` submits, so a second run against the
same seed is refused at the first spec. Identity is the dev actor headers
everywhere but `auth`, so specs run against `vite dev`, never a production
build (playwright.config.ts says why), with one exception below.

`playwright.production.config.ts` is the one config that runs a production
build: `vite preview` on 4173, serving the deploy's own headers and a
`config.json` naming `https://api.test`, both written by
`scripts/write-web-config.mjs`. It is the second place that stubs:
`e2e/productionApi.ts` fulfils every API call and `e2e/idp.ts` the
production authority, since a production bundle has no dev header path.
`production.spec.ts` fails on any CSP violation, on an API origin the CSP
does not list going unblocked, on a second `config.json` request per load,
and on a missing `config.json` that does not show `ConfigFailure`. It needs
no stack: run it with `make web-production`, which `make test` includes. Assert on roles and visible text, not
CSS — with one deliberate exception: a requirement id may be reached through a `data-` attribute
(`data-position-id`, `data-warning-code`), because CR-010 keeps those ids out
of driver-facing wording and a spec keyed on the friendly name would fail on
the next copy edit.

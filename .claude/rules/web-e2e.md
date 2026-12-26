---
paths:
  - 'web/e2e/**'
  - 'web/playwright*.config.ts'
---

# Browser tests

**To run them:** `make api-run` in one terminal, then `make e2e` in another. It reseeds first,
and it must. Start the API again before every `make e2e`: the reseed breaks the open database
connections of an API that has already answered, and then specs the branch never touched fail.
Both need the same `PG_DB`, and `make e2e` refuses an API on another database.
CI runs them on every pull request, in Chromium and WebKit.

- **They drive the real API and database and never mock.** Two places stub, because the real
  thing cannot be reached there: sign-in (`auth.spec.ts`, `idp.ts`) and the production bundle
  (`production.spec.ts`, `productionApi.ts`). Add no third.
- **All specs share one database.** A spec's folder says which project runs it: `office` on
  desktop Chromium, `android` on the Pixel 7, `phone` on Android and iOS, `shared` on all three.
  A spec that writes creates its own units and tyres in Sandbox and names them with
  `uniqueRunSuffix()`, because another spec may dispose of a seeded one. Nothing writes readings
  to the tenant that `dashboard.spec.ts` reads.
- **Find things by role and visible text**, not CSS. The exception is a requirement or
  position ID, which drivers never see: use its `data-` attribute, such as
  `data-warning-code`.
- **Focus is proved here**, with real key presses: jsdom and user-event move focus past
  `inert`.
- **Text beside a figure** is read with `{ useInnerText: true }`: `toContainText` runs block
  text together. Prove the assertion with a wrong value planted on the real page.
- **`make web-production` tests the production build** under the deploy's own headers and
  `config.json`. It needs no API. Use it for a content policy, a header, startup or anything
  `vite dev` hides.

A green run says nothing about how long a driver takes. Playwright taps as fast as the browser
accepts, and "offline" is simulated. Never report the three-minute aim as met: that takes a
trained driver, a real phone, gloves and the sun.

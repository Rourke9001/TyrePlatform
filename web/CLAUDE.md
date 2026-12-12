# web/

React + Vite. **One application, one deployment** (IR-UI-001): a
mobile-optimised capture interface and a desktop-optimised management
interface, reached by role-appropriate routes within it. They share components
but not priorities — see the capture target below.

## The capture target

> A trained driver completes a ten-position vehicle in a median of **3 minutes**
> (NFR-USE-001), and a 26-position combination in **7 minutes** (NFR-USE-001a).

These are UX targets the capture app is designed to, not acceptance criteria
or KPIs (CLAUDE.md, The capture target).

Three tread readings per position means a superlink is **108 numeric entries**.
Every interaction decision follows from that arithmetic:

- Thumb keypad, not the OS keyboard. Auto-advance between boxes.
- No modals, no confirmation steps, no navigation between positions.
- Large hit targets — this is used with **work gloves on**, in **direct
  sunlight** (NFR-USE-003, NFR-USE-004). High contrast is a functional
  requirement, not a style choice.
- Never ask for the same value twice (NFR-USE-006).
- Preserve input across backgrounding (NFR-USE-011) — a driver *will* get a
  phone call mid-inspection.
- Success must be shown explicitly (NFR-USE-010). Drivers cannot be expected to
  infer success from the absence of an error.

**Before adding anything to the capture flow, count the taps it costs.** A
feature that improves the dashboard and adds three seconds per position adds
over a minute to a superlink, and slow capture costs adoption.

The reference for the interaction model is the Confluence page *Driver
Capture Prototype v1.0* (pageId 13238274, under *UI Prototypes v1.0* in the
Specification tree). `docs/prototypes/driver_capture_prototype.html` is a
gitignored working copy of it and may be stale.

## The network (ADR-0009)

Online-first with a durable submit outbox — not an offline sync engine.

- Reads (vehicle lists, configuration) are fetched live; nothing replicates
  the register to the phone.
- The one in-progress inspection is held durably on-device until the server
  acknowledges it, with a visible outbox indicator, an explicit "Sync now" and
  a stale-queue warning after ~2 days. Never depend on background sync — iOS
  Safari has no Background Sync API and evicts storage aggressively.
- Each inspection carries a client-generated UUID; the server treats
  submission as idempotent, so replaying the outbox is safe.
- Photographs queue apart from readings and go after their inspection
  (`src/capture/photoQueue.ts`, TYRE-152).
- Each draft, outbox entry and photograph sends only under the session of the
  driver who captured it (U104, ADR-0016).
- An actor who is not tenant-wide opens a capture only from an open task of
  theirs, and the server refuses a submit without one (TY029).
- A render error leaves the shell and the outbox indicator mounted, and a list
  already loaded stays through a failed refresh (U54, TYRE-334).

`.claude/rules/web-capture.md` has the detail of this section, of Sign-in and of
the entry bundle. It loads with the capture, driver, shell and auth files, the
API client's dev header files, the photo data file and the CSP config.

## Sign-in (ADR-0016)

`src/auth/oidc.ts` is the only file that imports oidc-client-ts, and it ships in
the entry (U175). `src/api/token.ts` is the token store. Dev and vitest use the
dev headers; a production build has only the bearer path.

## Browser tests (e2e/)

`e2e/` holds Playwright specs, which drive the real dev stack and never mock,
with two exceptions: the `auth` project (`e2e/idp.ts`) and the production config
(`e2e/productionApi.ts`). Run `make e2e`, which reseeds, with `make api-run` in
another terminal; `make web-production` needs no stack. Assert on roles and
visible text, not CSS. **A green `make e2e` says nothing about the capture
target**, which is still unmeasured. `.claude/rules/web-e2e.md` has the rest, and
loads with `e2e/`.

## Conventions

- Function components and hooks, except `src/shell/RouteErrorBoundary.tsx`,
  the one class (U54). `strict: true`. No `any`.
- Tanstack Query for server state; `useState`/`useReducer` for local. No Redux.
- Dexie over IndexedDB for the durable submit outbox and the photograph
  table beside it (ADR-0009); only `outbox.ts`, `draft.ts`, `useOutbox.ts`
  and `photoQueue.ts` touch Dexie.
- A file under `web/public/` ships unhashed at the site root: the web-app
  manifest and the four icons (TYRE-154). The owner's artwork replaces an
  icon under the same name, and `lint/webManifest.test.ts` checks each
  icon's pixel size.
- Prettier owns layout — do not hand-format, and do not argue with it in
  review. eslint runs the type-aware recommended and stylistic tiers with
  `eslint-config-prettier` last, so exactly one tool has an opinion about any
  given line.
- Money arrives from the API as a **string**. Keep it a string. Format for
  display, never `Number()` it — JavaScript has no decimal type and this is the
  one place that matters.
- Do not convey information by colour alone (NFR-USE-009). Sort identifiers in
  natural order, not lexicographic (NFR-USE-012) — `POS2` before `POS10`.
- Colours and type live in `src/theme/tokens.ts` only, consumed through CSS
  custom properties (TYRE-27). A hex or font literal in a component is a bug.
  The capture app's per-reading status colours are fixed and keyed to state
  *names*; the dashboard's tread bands take a one-hue ramp keyed to band
  *ordinal* (`--data-1` to `--data-5`, `treadBandStep`), since the band count is
  tenant configuration; above five bands each fill blends the neighbouring
  stops (`src/ui/bandFill.ts`, U56), in a lazy module so the capture route
  does not carry it; the mm thresholds that assign either are tenant
  configuration and never reach this codebase (rule 5). Fonts are
  self-hosted woff2 files in `src/theme/fonts/` (Atkinson Hyperlegible Next
  and Mono, `fonts.css`, TYRE-446), never a CDN. The capture app must render
  on a flaky depot connection, and a font fetch is a third-party dependency
  the driver's flow must never wait on (ADR-0009).
- The web origin's CSP and `Permissions-Policy`
  (`web/staticwebapp.config.json`) never apply under `vite dev`, so a new
  image source, camera or location use needs a header change that only the
  production browser check or staging shows (ADR-0019).
- Tenant branding (display name, primary colour, nullable logo) is tenant
  configuration in the database (`app.configuration` key `branding`), served
  by `GET /api/org/branding` and applied by `src/theme/ThemeProvider.tsx`,
  which derives hover/pressed shades and a contrast-safe on-brand from the
  one colour a tenant picks (TYRE-26/27), and sets only the four brand
  tokens on the root; every other token comes from the stylesheet
  `src/theme/themeStyle.ts` installs before boot (TYRE-445).

## The design system (ADR-0015, ADR-0020)

**UI design skills advise; this file, ADR-0015 and ADR-0020 decide.** `ui-ux-pro-max`
(project plugin) is for design direction: palette, type, layout, UX rules.
`web-design-guidelines` (`.claude/skills/`) is a `file:line` audit for
accessibility, forms, focus and motion, for the owner to call by hand. It is
not a step of a plan or a PR: it fetches its rules from a third-party URL
each time it runs, and on TYRE-322 it passed a panel whose focus and
live-region bugs reached review (TYRE-512, U303). Where either one
contradicts the repo, the repo wins:

- ADR-0015 is the one styling substrate: `tokens.ts` and plain CSS, Radix for
  the hard controls, inline SVG charts. ADR-0020's Tread design system is
  built on it. No Tailwind, shadcn, GSAP or component library, whatever a
  search result recommends. Fonts stay self-hosted
  (`web/src/theme/fonts.ts`), never a CDN.
- Never run `ui-ux-pro-max` with `--persist`. The token file is the design
  authority, and a `design-system/MASTER.md` would be a second one.
- ADR-0020's Tread design system replaces the TYRE-238 kit and its accepted
  mockups on every route, capture included (epic TYRE-443).

The same precedence holds for `frontend-design`, `dataviz` and `impeccable`.

`/dev/design` is Tread's gallery, where a change is looked at before it is
reviewed, and `src/ui/legacy/` is closed to new imports.
`.claude/rules/web-manager-screens.md` has the detail for the gallery,
`DataTable`, `BandChart` and the dashboard, and loads with those files. Rules
that are not visible in the code:

- Copy stays straight-quoted and sentence case (`/unslop`), not curly quotes
  or Title Case.
- Dates render through `src/time/tenantTime.ts` (rule 6), never through
  `Intl` directly.
- The capture route is designed to the three-minute target and held to its
  bundle budget first. NFR-USE-004 floors its targets at 44px, and the
  keypad and tiles sit at 56 to 64px for gloves. A design skill's 44px is
  that floor, not a size to shrink to.
- Every wire code becomes words in `src/domain/vocabulary.ts` and nowhere
  else: severity, `judgedAt`, `unavailable`, tread source, band range. A
  band is labelled from its bounds, never from `bandLabel` (U40).
  The three exceptions are unit codes (`src/units/units.ts`), the currency
  symbol (`src/api/money.ts`) and the role words the static frame shows
  (`src/domain/roles.ts`): the capture entry imports all three, and
  `vocabulary.ts` stays out of its budget.
- The capture route must not pay for the manager app (TYRE-238). `npm run
  bundle:check` (`scripts/check-capture-bundle.mjs`, in `make lint` and CI) fails
  when the entry passes a ceiling in `bundle-budget.json`, when a capture or
  driver module loads only through a dynamic import, or when oidc-client-ts is
  not in the entry alone. The fix for an unplanned rise is the import, not the
  ceiling (U84, U200).
- The word "roadworthy" appears in no label, legend or aria text; the
  platform reports the tenant's configured thresholds (CLAUDE.md).
- A money figure is `Money` (`src/api/money.ts`) and rendered only by
  `formatMoney`, in the tenant's currency (`useCurrency`). An absent one
  (`null` on the wire) must read "Hidden" or "Not valued" with the
  unvalued count beside it, never 0 (U36, NFR-PRO-002/003).
- On the manager screens a tread reading shows one decimal with a point
  (`formatMm`, "4.0 mm"). Capture writes its own compact "4mm" and "4.5mm"
  (U164, ADR-0020). Millimetres never go through `Intl`'s en-ZA format,
  whose decimal separator is a comma.
- Every displayed number groups thousands with a comma, as money does:
  "1,234 tyres", "416,180 km", "R1,234.00" (U55). The separator is written
  once, in `groupThousands` (`src/format/groupThousands.ts`), which
  `formatMoney`, `formatCount`, `formatPct` and the capture route's
  kilometres all call. eslint refuses `Intl.NumberFormat`, whose en-ZA
  grouping is a no-break space.
- Inflation band identifiers become words in `vocabulary.ts`
  (`inflationBandLabel`, TYRE-271), relative to the tenant's configured target
  pressure.

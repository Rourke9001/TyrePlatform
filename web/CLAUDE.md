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
- Photographs queue apart from readings (TYRE-152,
  `src/capture/photoQueue.ts`). One is compressed on the phone
  (`photoCompress.ts`: upright, the tenant's longest edge and quality, no
  EXIF) and held for its draft's cell; the outbox's acknowledgement of the
  inspection releases it, and `flushPhotos` sends one at a time after the
  inspection, on every outbox trigger and after Send, under the driver who
  took it. A refused one waits for its Remove in the outbox band. The office
  fetches each photograph's bytes only when it is shown
  (`src/fleet/photos.data.ts`), so the web CSP lists `img-src 'self' blob:`.
  The tyre sheet calls `addPhoto` from the Photo button on every tyre and
  from the photo step where the tenant requires one (TYRE-448). On a clean
  tyre Photo is one tap only until the pressure hold closes the sheet; after
  that the driver reopens the tyre, taps Photo, then Done.
- The API origin comes from `/config.json` at startup (ADR-0019,
  `src/api/runtimeConfig.ts`), preloaded beside the entry. A production
  build that cannot read it shows `ConfigFailure`, sends nothing, and
  retries in place on "Try again" or when the signal returns
  (`src/shell/boot.ts`). A dev build never fetches it.
- An actor who is not tenant-wide opens a capture only from an open task of
  theirs on that unit, judged from `GET /api/my/tasks`
  (`src/capture/taskGate.ts`), and the server refuses a submit without one
  (TY029). Today (`/my`, still "My inspections" in the nav) lists an
  inspection held on the phone with its Continue button, and the sign-out
  refusal links to it (TYRE-319, TYRE-448).
- Each draft, outbox entry and photograph is stamped with the capturing
  driver's Entra `oid` and sends only under that driver's session; a sign-in
  by anyone else is undone while one is held, and sign-out is refused while
  anything is, a photograph included (U104, PD-S3, ADR-0016, U270).
- A render error on any route, capture included, leaves the shell and the
  outbox indicator mounted and offers "Try again" (`RouteErrorBoundary`,
  U54; its `retry` says which routes remount in place and which reload).
  On capture, `useDraftLifecycle` restores every entry already written to
  the draft, the review's comment and defect report included, so a remount
  loses only the keystroke whose render threw. Entries after a "degraded" storage
  fault were never written, so they are not kept; the fault is held in
  memory above the boundary (`src/capture/storageFaults.ts`) until the
  inspection it concerns has ended, so its banner survives a remount and a
  navigation, and the error screen says the last readings may be missing
  (TYRE-339). On `/capture/:vehicleId` and `/my` the second failure in a
  row at one location escalates: "Try again" first fetches the route's
  server data again, for no longer than `REQUEST_TIMEOUT_SECONDS`, and a
  fetch that fails or pauses keeps the copy it had (TYRE-340). `/my`
  remounts against its query cache and keeps a list it has loaded through
  a failed or paused refresh, with a notice when the refresh failed, or
  shows "Loading…" once the cache has dropped it, until the signal returns
  (TYRE-334). From that second failure the capture error screen also offers
  to discard a draft the signed-in driver may carry, behind
  `ConfirmDiscard`, and leaves the outbox untouched (TYRE-333).
- The app installs from a static manifest with no service worker (TYRE-154,
  ADR-0009's amendment). An installed iOS app has its own storage apart from
  Safari's, so a driver signs in once more there and anything held in Safari
  stays in Safari. The hint on Today is hidden while a draft, an
  outbox entry or a photograph is held, and Chrome's own prompt is cancelled
  on every route (`src/driver/installOffer.ts`).

## Sign-in (ADR-0016)

`src/api/token.ts` is the token store and sits in the entry: it reads the
library's stored user through `getUser()` before each call, and keeps only
the last-known subject (U104) and the branding tenant in keys of its own
(TYRE-471). `src/auth/oidc.ts` is the only file that imports
oidc-client-ts, and it ships in the entry, since the driver's renewal,
sign-in and sign-out wait on it (U175, ADR-0016's amendment). Under vite dev and vitest the dev
headers remain the default; `localStorage["tyre.dev.auth"] = "bearer"`
opts a session into the bearer path. On the dev header path the dev actor id
stands in as the U104 stamp, and only under `import.meta.env.DEV`. A
production build has only the bearer path, `scripts/check-dist-dev-strings.mjs`
(in `make web-bundle` and CI) fails a build that still names the dev headers
or keys, and `scripts/check-capture-bundle.mjs` fails one whose entry does
not carry oidc-client-ts, or that carries it in a lazy chunk too.

## Browser tests (e2e/)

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

The design skills advise; `tokens.ts`, ADR-0015's substrate and ADR-0020's
Tread system decide. Every route is on Tread (epic TYRE-443).

`src/ui/legacy/` holds what is left of the old kit: the Radix Select the
dashboard's and Exceptions' filters keep until a Tread select keeps the
combobox role, with its rules in `ui.css`, which both route modules
import. eslint refuses any other import from it everywhere but the DEV-only
gallery. `/dev/design` is Tread's gallery: each
`src/ui/gallery/<group>.gallery.tsx` exports a `section`, shown in a
Daylight and a Night shift column side by side, and it is where a change is
looked at before it is reviewed. Rules that are not visible in the code:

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
- The legacy Select is the one Radix import left, so the dashboard and
  Exceptions, which use it, load behind `React.lazy` in `routes.tsx`. The
  capture route must not pay for the manager app (TYRE-238). `npm run
  bundle:check` (`scripts/check-capture-bundle.mjs`, also in `make lint` and
  CI) reads the build manifest and fails on any of three findings, all
  printed before it exits:
  - The entry's static closure is past its ceiling in `bundle-budget.json`
    in any of three figures: JS and CSS in gzip bytes, fonts in raw bytes, since woff and
    woff2 are already compressed. A lazy chunk loads with its route, so it
    is not counted.
  - A module under `src/capture/` or `src/driver/` is reachable from the
    entry only through a dynamic import, so the driver's flow would wait on
    a chunk fetch (ADR-0009, rule 7).
  - The entry's static closure does not carry oidc-client-ts, or a lazy
    chunk does (U175, ADR-0016's amendment).

  Each figure's ceiling has 10% headroom over the figure it was set from
  (U200), with a one-line reason beside it. A rise under a ceiling passes,
  and shows in the PR's "Capture bundle size" job summary, which sets the
  base branch's figures beside the PR's. The PR names the import that grew
  the entry, since the fix for an unplanned rise is the import (U84). A JS
  rise of a byte or two with no import change can be a lazy chunk's new
  filename hash in the entry's preload map (#146), not growth. A ceiling is
  raised by a hand edit of the file, with its reason there and in the PR. No
  flag writes it (TYRE-474).
- The word "roadworthy" appears in no label, legend or aria text; the
  platform reports the tenant's configured thresholds (CLAUDE.md).
- A money figure is `Money` (`src/api/money.ts`) and rendered only by
  `formatMoney`, in the tenant's currency (`useCurrency`). An absent one
  (`null` on the wire) must read "Hidden" or "Not valued" with the
  unvalued count beside it, never 0 (U36, NFR-PRO-002/003).
- The dev tenant and actor switchers live in the collapsed dev bar after
  the content (`src/shell/DevBar.tsx`), never in the header (TYRE-242).
- Below `breakpoint.phone` (640px, `src/theme/tokens.ts`) `DataTable` renders
  one card per row, chosen by `usePhone()` (`src/ui/useMediaQuery.ts`), not by
  CSS: a table set to `display: block` loses its semantics for a screen reader
  (TYRE-238 comment 12938). `BandChart` is HTML, not SVG: one horizontal bar
  per band at every width, each row named "<label>: <count> tyres, <pct>%",
  with a table behind its disclosure and no hover tooltip; `usePhone()` only
  moves each label onto its own line above its bar (`data-form="rows"`), and a
  limit line is drawn only when the caller passes `limitBefore` (rule 5), which
  the dashboard never does. A CSS rule that switches at the same width writes
  640px and cites the constant.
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
- The dashboard (`src/dashboard/Dashboard.tsx`) is one `GET /api/dashboard`
  call with `staleTime: Infinity`, no refetch on focus and no retry; the
  Refresh button is the only refetch (FR-DSH-013). Every figure is a wire
  field; the page names the clock each one is judged at from `judgedAt`
  ("as inspected" for exceptions, "today" for the register and value at
  risk), or, for the three panels whose wire carries none (estate, tread
  depth, inflation), from the code the page names beside them. The spares,
  exceptions and at-risk lists are their own queries. A link off a depot
  view carries the depot, and a list that cannot narrow to a depot (the
  rigs) is not linked from a depot view. Whether the actor is depot-scoped
  is `me.scope` from `GET /api/me` (U87), never derived from `role` or from
  `me.depots`, which lists a user's depot rows whatever their role. The
  depot filter offers DEPOT and STORE depots only (U85).

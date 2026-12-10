---
paths:
  - 'web/src/capture/**'
  - 'web/src/driver/**'
  - 'web/src/shell/**'
  - 'web/src/auth/**'
  - 'web/src/*.tsx'
  - 'web/src/api/token.ts'
  - 'web/src/api/runtimeConfig.ts'
  - 'web/src/api/client.ts'
  - 'web/src/api/devTenant.ts'
  - 'web/src/fleet/photos.data.ts'
  - 'web/staticwebapp.config.json'
  - 'web/bundle-budget.json'
  - 'scripts/check-capture-bundle.mjs'
---

# Capture, sign-in and the entry bundle

The parts of `web/CLAUDE.md` that only these files need.

## The network (ADR-0009)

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

## The entry bundle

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

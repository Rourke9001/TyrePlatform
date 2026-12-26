# ADR-0022: The web app has four layers: data, transform, domain and presentation

- **Status:** Accepted
- **Date:** 2026-10-26

## Decision

| Layer | Where | What it may do |
|---|---|---|
| Data | `src/api/`, each feature's `*.data.ts`, and capture's stores | Only `src/api/` calls `fetch`. Only the files that `web/eslint.config.js` exempts open Dexie |
| Transform | `src/format/` and each feature's `*.view.ts` | Plain functions from what the server sent to what a page shows. No React |
| Domain | `src/domain/` | Types and words. No rule about tyres. It imports no other layer |
| Presentation | `src/ui/` and the pages | `src/ui/` imports only `theme/`, `format/` and `domain/`. A page reads through a hook |

`src/time/` and `src/units/` are hooks over the signed-in person, so they belong to
presentation. The page passes their result on to a transform or a `src/ui/` component.

Lint checks the imports of `src/ui/`, `src/domain/`, `src/format/` and `*.view.ts`, and the
`fetch` and Dexie bans everywhere. Capture keeps its data files in its own folder.

## Why

- Without it each page solves formatting, reshaping and fetching again, and the shared
  components start to reach into the app.
- A transform is tested as a plain function, so a page's test looks only at the page.
- The rules about tyres live in SQL. The usual clean architecture, with entities, use cases
  and repositories, would hold no logic here, or would hold a second copy of those rules.

## What this rules out

- A layer between the query library and the pages. It would only pass calls on.
- A rule about tyres in the web app. The one exception is capture's own warnings, in
  `capture/warnings.ts` and `capture/history.ts`, because the phone must judge without waiting
  for the network.

## Still to build

Three things have no home yet, so each office page decides them for itself: what to do when a
read fails, what a save makes out of date, and what a form still needs. A fault fixed on one
page stays on the next. Each gets one home, and no layer is added:

- **`src/office/`**, in presentation, holds `Load` and `Save`. An office page reads only
  through `Load` and writes only through `Save` (TYRE-531 and TYRE-514). Three reads stay
  outside, each in a file of its own. The design names them.
- **After a save, every office read is out of date.** This asks the server for more than a
  correct list of reads would. But nothing fails when such a list is wrong. A read is also
  asked again when somebody comes back to a page after a minute. Nothing runs on a timer.
- **`src/api/answerOf.ts`**, in data, says what the server's answer means: missing, refused,
  signed out, no answer or failed.
- **A form's rules** are plain functions in a file beside the form: what is missing, what is
  sent and what is said. They hold no rule about tyres. The server judges.

Lint will then refuse a query or a mutation hook in any file but the named ones. Capture does
not move: its outbox does this job for a harder case. The design is in
`docs/superpowers/specs/2026-12-office-redesign/09-target-structure.md`.

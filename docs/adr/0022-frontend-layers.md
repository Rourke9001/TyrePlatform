# ADR-0022: The web app has four layers: data, transform, domain and presentation

- **Status:** Accepted
- **Date:** 2026-10-26

## Decision

| Layer | Where | What it may do |
|---|---|---|
| Data | `src/api/`, each feature's `*.data.ts`, and capture's stores | Only `src/api/` calls `fetch`. Only the files that `web/eslint.config.js` exempts open Dexie |
| Transform | `src/format/` and each feature's `*.view.ts` | Plain functions from what the server sent to what a page shows. No React |
| Domain | `src/domain/` | Types and words. No rule about tyres. It imports no other layer |
| Presentation | `src/ui/`, `src/office/` and the pages | `src/ui/` imports only `theme/`, `format/` and `domain/`. An office page reads through `Load` in `src/office/` |

`src/time/` and `src/units/` are hooks over the signed-in person, so they belong to
presentation. The page passes their result on to a transform or a `src/ui/` component.

Lint checks the imports of `src/ui/`, `src/domain/`, `src/format/` and `*.view.ts`, and the
bans on `fetch`, Dexie, a query hook and a call of `src/api/client.ts` everywhere. Capture keeps
its data files in its own folder.

## How an office page reads

A page names a read from `src/office/reads.ts` and gives it to `Load`. `Load` says, in one set of
words, that the read is under way or failed, or that its thing is gone or not allowed, so a page
cannot forget to. When a refresh fails, the page keeps what it has, and one notice says what could
not be checked and when it was read. Only a 403 or 404 takes the page away. The driver's first page
reads the same way, and its reads are in `src/driver/driver.data.ts`.

`src/api/answerOf.ts`, in data, says what the server's answer means: missing, refused, signed out,
sign-in not renewed, no answer or failed.

What is kept from a visit is shown at once, and the page asks again when it opens. The dashboard,
the exceptions, the tyres at risk and the spares are slow, so they are asked again only after a
minute. Nothing runs on a timer.

These stay outside `Load`, each in a file that `web/eslint.config.js` names:

- **A truck's past inspections and the other trucks in Rotate** read several answers for one list
  or form. They hand the result to `Shown`, the part of `Load` that speaks.
- **Photographs.** Each is a read of its own, and one that fails must not hide the others.
- **Capture**, with its question whether an inspection is due, because it works with no signal.
- **The account and the look of the fleet**, which are read before there is a page.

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

Two things have no home yet, so each office page decides them for itself: what a save makes out
of date, and what a form still needs. A fault fixed on one page stays on the next. Each gets one
home, and no layer is added:

- **`Save`**, beside `Load` in `src/office/`. An office page will write only through it
  (TYRE-514).
- **After a save, every office read is out of date.** This asks the server for more than a
  correct list of reads would. But nothing fails when such a list is wrong. The minute of the
  slow reads then becomes the rule for every office read.
- **A form's rules** are plain functions in a file beside the form: what is missing, what is
  sent and what is said. They hold no rule about tyres. The server judges.

Lint will then refuse a mutation hook in any file but the named ones. Capture does not move: its
outbox does this job for a harder case. The design is in
`docs/superpowers/specs/2026-12-office-redesign/09-target-structure.md`.

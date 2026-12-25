# web/

React, TypeScript and Vite. One app: drivers capture on a phone, managers work at a desk.
`docs/adr/` has the reasons: 0009 for the network, 0015 and 0020 for the design system,
0016 for sign-in.

## Where to look first

- **The office design** is in `docs/superpowers/specs/2026-12-office-redesign/`. It is
  approved. `08-tread-rules.md` there says how screens look and speak, and it wins where
  another file in the folder differs. The server's own refusals stand.
- **`/dev/design`** shows every shared part. Look at a change there and in the running app,
  in both themes, before you call it done.
- **`src/ui/`** has the shared parts. If one nearly fits, extend it. Do not write a second.

## Data

- Server data goes through TanStack Query. A form saves through `useFormMutation`, so that
  failure and focus behave the same everywhere. Other state is `useState` or `useReducer`.
  The office pages are moving to one `Load` for reading and one `Save` for writing
  (`09-target-structure.md` in the design folder). Once those exist, use nothing else.
- **A failed read must never look like an empty one.** Say that it failed. If data is already
  on screen, keep it and say so beside it: only a 403 or 404 replaces the page.
- After a save, every read it could change is read again. If you are not sure, refresh more,
  not less: `Save` will refresh them all. An answer of 400 to 499 is never tried
  again by itself.
- The server sends the limits and dates that a rule needs. The web compares. It does no
  calendar sums and picks no rows.
- A success message says what was saved, taken from what was sent, not from what is in the
  form now.
- Follow a link inside the app with the router. A plain `<a href>` reloads the app and
  loses what is on the page.

## Words and figures

- A code from the server becomes words in `src/domain/vocabulary.ts`. Never show a code,
  and never show the server's own message to a driver.
- Money stays a string. Only `formatMoney` prints it. Money that is absent reads "Hidden" or
  "Not valued", never 0.
- Dates print through `src/time/tenantTime.ts`, numbers through `src/format/`, tread through
  `formatMm`.
- Sort fleet numbers naturally: `POS2` before `POS10`.
- Sentence case. Never "roadworthy", except in the notice that the SRS asks for on the
  managers' tread reports.

## Look

Colours, type and sizes come from `src/theme/tokens.ts`, through CSS variables. Plain CSS,
Radix for the hard controls, SVG or HTML for charts, and fonts from our own origin. No other
UI library, whatever a design skill suggests. After renaming a class, search `web/src` for
the old name: nothing ties a `className` to its stylesheet.

## Everyone can use it

- Colour is never the only sign.
- After an action, focus goes somewhere useful: the first wrong field, the message, or the
  heading of what replaced the page. It never drops to the top of the document.
- A message that appears after an action is announced. The element with `role="status"` must
  be on the page before its text changes, or nothing is read out.

## Capture

Drivers wear gloves and stand in the sun. The aim is three minutes for a ten-position
vehicle. A clean tyre costs its digits and nothing else. Anywhere else in capture, an added
tap needs a reason in the spec.

- While a driver is entering tyres, nothing asks, covers the screen or waits. Capture asks
  only before work is thrown away, and before sending with tyres unread.
- Nothing the driver has entered is ever lost. Write it to the phone before you act on it,
  and hold it until the server has it. If a write fails, say so and keep it on the screen.
- Capture code ships in the first download. Keep manager-only code out of it: `npm run
  bundle:check` fails when it grows past its budget. If it does, find the import. If it is
  the driver's own feature, raise the budget in `bundle-budget.json`, say why there, and
  name it under Decisions in the pull request.

`.claude/rules/web-capture.md` has the rest.

## Headers

A new image source, camera or location use needs a change in `staticwebapp.config.json`.
`vite dev` does not apply those headers, so run `make web-production` to see it work.

## Tests

- Test what a person sees and does: roles and visible text, not CSS or internals.
- See a new test fail before you trust it. Count a save's calls only after its success text
  shows.
- Prove a new lint ban or check, here or in `scripts/`, with one planted case per form the
  language allows: a call, a destructure, an alias, bracket access, each folder depth.
- Break the network, press twice, and change a field while a save is running. Most of our
  faults were in one of those three.
- `make e2e` drives the real stack in a browser.

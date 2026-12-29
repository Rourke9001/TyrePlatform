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
  - 'web/bundle-budget.json'
---

# Capture, sign-in and the first download

## What the phone holds

- Each draft, inspection and photograph carries the driver who made it, and is sent only under
  that driver's session. While anything is held, anyone else's sign-in is undone and sign-out
  is refused. Phones are personal, so do not polish the words for a second driver. Work sent
  under, or thrown away by, someone else is still a bug.
- Photographs have their own queue. One never delays an inspection or makes it fail. They go one
  at a time once the server has the inspection, and each stays until the API has it. The send
  loops in `outbox.ts` and `photoQueue.ts` are separate: a fault in one is probably in the other.
- A write that fails is remembered in memory (`storageFaults.ts`), never in the failed store.

## The driver's flow

- An inspection starts only from an open task of the driver's own on that unit. The server
  refuses one without it.
- An unread tyre, a warning or a missing photograph never stops Send. There is no navigation
  between tyres.
- A control on a driver's screen takes `--target-glove`, a keypad key `--target-key`. 44 px is for
  desks only.
- `warnings.ts` works out its own warnings from the tenant's settings, because it cannot wait
  for the network. It repeats some of the rules in `app.reading_findings`, so change the two
  together.

## Without signal

- There is no service worker, so a reload without signal ends on the browser's error page. Retry
  in place, also when sign-in is unavailable, and keep the shell and the outbox band on screen.
  Only the office's error page and a page whose code did not come may reload, and only when the
  server has just answered.
- Never reset or remove the capture query for a unit. Fetch again and keep the old copy until
  the new one arrives.
- The API's address comes from `/config.json` at the start. A production build that cannot
  read it says so, sends nothing and retries in place. It never guesses a relative address.
- An app installed on an iPhone does not share Safari's storage. So the install hint stays
  hidden while anything is held, or while that is not known, and Chrome's own prompt is
  cancelled on every route.

## Sign-in

- Only `src/auth/oidc.ts` imports `oidc-client-ts`, and it ships in the first download. The
  library's stored user is the only copy of the tokens. Read it through `src/api/token.ts`.
- `vite dev` signs in with headers. To use the real path there, set
  `localStorage["tyre.dev.auth"]` to `"bearer"`. Keep anything that names a dev header or key
  behind `import.meta.env.DEV`, and add its name to `scripts/check-dist-dev-strings.mjs`, which
  finds only the names it lists.

## Raising a size budget

Take the figure from CI, not from your own build. If a package update caused the rise, name
the package and its bytes in the reason.

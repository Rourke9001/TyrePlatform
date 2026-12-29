---
paths:
  - 'web/src/ui/**'
  - 'web/src/office/**'
  - 'web/src/dashboard/**'
  - 'web/src/fleet/**'
  - 'web/src/theme/**'
  - 'web/src/settings/**'
  - 'web/src/admin/**'
---

# The office screens

- **A new or changed part in `src/ui/` gets a sample** in `src/ui/gallery/`, and the pull request
  shows it in both themes. Names, fleet numbers and figures in a sample are invented, never copied
  from a real fleet or the pilot's fixture: screenshots are public.
- **A list is a `DataTable`**, which draws cards on a phone. Never do that with `display: block`: a
  screen reader loses the table. `usePhone()` gives the width in code, and CSS uses the same 640px.
- **A chart is our own part**, coloured by tokens, with a table behind it (ADR-0015).
- **A page hangs on one whole `Load`. Any other read is a part (`beside`)**, which speaks in its own
  place. What a person types or chooses is state above it. Its sentences are made only in
  `office/words.ts`.
- **The dashboard, exceptions, at risk and spares reads are tried once, and asked again after a
  minute** (`slow` in `office/reads.ts`), until TYRE-256 makes them fast. Never run one on a timer.
  The dashboard's main figures come from one read, to share one moment.
- **Say which day a figure is judged on**, from the API's `judgedAt`, and how many days ago a tread
  was read, counted by the server. A tyre whose age differs from its list's shows its own.
- **Whether someone is limited to depots is `me.scope`**, never `role` or `me.depots`.
- **A link from a depot's view keeps the depot**, and never leads to a list that cannot be
  narrowed to one. A depot filter offers only the types `DEPOT` and `STORE`.

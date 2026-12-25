---
paths:
  - 'web/src/ui/**'
  - 'web/src/dashboard/**'
  - 'web/src/fleet/**'
  - 'web/src/theme/**'
  - 'web/src/settings/**'
  - 'web/src/admin/**'
---

# The office screens

- **A new or changed part in `src/ui/` gets a sample** in `src/ui/gallery/`. Open the real
  page in both themes, and report which page you looked at and what you saw.
- **`src/ui/legacy/` is closed.** Use `src/ui/Select.tsx`, and move the dashboard and
  Exceptions filters to it when you change them.
- **A list is a `DataTable`**, which draws cards on a phone. Never do that with
  `display: block`: a screen reader loses the table. `usePhone()` gives the width in code, and
  CSS uses the same 640px.
- **A chart is our own part**, coloured by tokens, with a table behind it. A chart library
  needs a change to ADR-0015.
- **The dashboard's main figures come from one `GET /api/dashboard`**, so that they share one
  moment. Do not retry it.
- **Say which day a figure is judged on**, from the API's `judgedAt`. If the API does not send
  it, add it there.
- **Whether someone is limited to depots is `me.scope`.** Never use `role`, or `me.depots`,
  which can list depots for someone who is not limited.
- **A link from a depot's view keeps the depot.** Do not link to a list that cannot be
  narrowed to one. A depot filter offers only the types `DEPOT` and `STORE`.

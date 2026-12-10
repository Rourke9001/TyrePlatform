---
paths:
  - 'web/src/ui/**'
  - 'web/src/dashboard/**'
  - 'web/src/fleet/**'
  - 'web/src/theme/**'
  - 'web/src/settings/**'
  - 'web/src/admin/**'
  - 'web/src/shell/**'
---

# The manager screens

## The old kit and the gallery

`src/ui/legacy/` holds what is left of the old kit: the Radix Select the
dashboard's and Exceptions' filters keep until a Tread select keeps the
combobox role, with its rules in `ui.css`, which both route modules
import. eslint refuses any other import from it everywhere but the DEV-only
gallery. `/dev/design` is Tread's gallery: each
`src/ui/gallery/<group>.gallery.tsx` exports a `section`, shown in a
Daylight and a Night shift column side by side, and it is where a change is
looked at before it is reviewed.

## Screens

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

# ADR-0022: The web app is held to four layers: data, transform, domain, presentation

- **Status:** Accepted (owner, 26 Oct 2026, with U156). Amended 24 Dec 2026
  by owner rulings U324 and U326 (TYRE-517): a home for failed reads, for
  what a save makes out of date and for a form's rules (Amendment, below)
- **Date:** 2026-10-26
- **Deciders:** Rourke (owner), with the TYRE-443 rebuild
- **Related:** ADR-0009 (outbox), ADR-0015 and ADR-0020 (substrate and
  Tread), ADR-0016 (sign-in) · TYRE-443 · the design spec
  `docs/superpowers/specs/2026-10-26-tread-frontend-design.md`

## Context

The owner asked for the Tread rebuild to follow SOLID principles and a clean
split of domain, data and transform code. Today the split is by feature
folder only. A screen such as `dashboard/Dashboard.tsx` fetches, reshapes
wire data and renders in one file, and `ui/` components and screens import
across each other freely. Nothing stops a component from calling the API or
a screen from formatting money its own way.

What makes the choice non-obvious:

- **The business rules are not here.** Valuation, exceptions and
  thresholds live in SQL with one implementation (CLAUDE.md, Where logic
  belongs). A frontend "domain layer" in the usual sense, holding entities
  and rules, would be a second implementation and the drift the three-way
  agreement exists to catch. The one rule the frontend holds on purpose is
  `capture/warnings.ts`, the independent capture-side check.
- **The capture entry pays for every import** (ADR-0009, the bundle gate).
  A layer that pulls a shared module into the entry costs every driver.
- **About 200 files and their tests exist.** Moving them all to new folders
  in one change buries the redesign in renames.

## Options considered

### Option A: feature folders only, as today

Each feature owns its fetching, shaping and rendering.

Why it is attractive: no change, and a feature reads top to bottom in one
place. **Its real downside:** nothing enforces where formatting, wire
reshaping or fetching happens, so each screen solves them again, and the
Tread library could start importing app code.

### Option B: full clean architecture (entities, use cases, repository interfaces, injected adapters)

Why it is attractive: the textbook shape, testable at every seam. **Its
real downside:** in a thin client whose rules live in SQL, the use-case and
repository layers carry no logic, only indirection, and they sit between
Tanstack Query and the screens that need its cache and loading states. The
entity layer invites the second implementation of tyre rules that CLAUDE.md
forbids.

### Option C: four thin layers with an import rule each, enforced by lint

Data, transform, domain and presentation, mapped onto the folders that
exist, with eslint refusing an import that crosses a layer the wrong way.

Why it is attractive: it gives the separation the owner asked for, keeps
Tanstack Query as the data seam, and holds no logic the database owns. The
rule is checked by `make lint`, not by convention. **Its real downside:**
feature folders still mix a screen's data hook, view model and components,
so the layer is read from the file's role, not only its folder; and the
older screens do not meet it until they are ported.

## Decision

We will hold the web app to four layers, each with an import rule enforced
by eslint `no-restricted-imports` and `no-restricted-globals`:

- **Data** is `src/api/` (the client, wire types and fetchers), each
  feature's `*.data.ts` (the query hooks its screens read through, kept
  beside them so two features never edit one file), and, for capture,
  `capture/outbox.ts`, `capture/draft.ts` and their hooks. Only `src/api/`
  calls `fetch`, and only the outbox and draft open Dexie.
- **Transform** is `src/format/` and each feature's `*.view.ts`: pure
  functions from wire shapes to what a screen shows, tested without React.
  A transform imports from domain and other transforms only.
- **Domain** is `src/domain/`: types and vocabulary, with
  `ui/vocabulary.ts` moved into it. It holds no tyre business rule. It
  imports nothing from the other layers.
- **Presentation** is `src/ui/` (Tread's components) and the feature
  folders' screens, with the hooks the screens call: `src/time/` and
  `src/units/` are React hooks over the signed-in actor, not transforms.
  `src/ui/` imports only `src/theme/`, `src/format/` and
  domain, never `api/`, `auth/`, `units/`, `time/` (both read the actor)
  or a feature. A screen reads data through a
  hook and renders a view model; it never calls `fetch`.

SOLID is applied the way React supports it: one job per component and per
module (single responsibility); variants as props and composition, not
forks (open and closed); narrow props, so a component takes the view model
it renders and not a wire object (interface segregation); screens depend on
hooks and view models, not on the client (dependency inversion).

## Consequences

**Good:**

- Formatting, wire reshaping and fetching each have one home, and lint says
  where.
- Tread's library stays reusable: it cannot reach app state.
- View models are tested as plain functions, so a screen test checks
  rendering, not arithmetic.
- No tyre rule gains a second implementation.

**Bad:**

- Until every screen is ported, older screens break the rule. The import
  rules cover `src/ui/`, `src/domain/` and the transforms (`src/format/`
  and each `*.view.ts`). A manager screen, ported or not, is held only to
  the `fetch` and Dexie bans.
- A view model per screen is more files than one component that does
  everything.
- `capture/` keeps data-layer files in a feature folder, because the
  entry must carry them and a move buys nothing.

**Revisit when:**

- a frontend rule other than `warnings.ts` is proposed, which would mean
  the domain layer is starting to hold logic the database owns;
- the lint scope still excludes screens after the last Tread port.

## Amendment, 2026-12-24 (U324, U326, TYRE-517)

The four layers left three things without a home, so each office screen
decides them for itself: what to do when a read fails, what a save makes out
of date, and the rules of a form. The Tread review of December 2026 counted
22 components that fetch and judge a failure on their own, 25 hand-written
lists of what a save makes out of date, and one failure sentence typed in 15
places. The first page is changed by 27 of the office's 33 saves and is told
about 5. A fault fixed on one page stayed live on the next, twice.

Each of the three gets one home. No layer is added.

- **`src/office/`**, in presentation, holds `Load` and `Save`, and knows
  nothing of tyres. `Load` is the only way an office page reaches its data.
  It draws loading, missing, refused and failed. Missing and refused replace
  what is on screen. Any other failure keeps it, and the typed text, under
  one notice. `Save` is the only way an office page changes something. It
  guards the press, says the answer, and holds the question that a final
  action asks first.
- **What a save makes out of date** is every office read, after any answer
  but a sign-in problem. There is no list to keep. The phone's own reads, who
  the person is, the fleet's colours and photographs are not office reads.
- **`src/api/answerOf.ts`**, in data, says what an answer means: missing,
  refused, signed out, no answer or failed. `Load`, `Save` and the sign-in
  gate all read it. An answer from 400 to 499 is final and is not retried.
- **A form's rules** are a plain function in a file beside the form: what is
  still missing, what is sent, what is said afterwards and how to put it
  right. It imports no React, so its tests need no screen. It holds no tyre
  rule. The server judges, and this says only what the form still needs.

A read is asked again when somebody comes back to a page more than a minute
after it was read, and after any save (U324, which amends U41). Nothing runs
on a timer.

**What lint covers.** The import rules named the library and the transforms,
and held a screen to the `fetch` and Dexie bans alone. From TYRE-531 on, lint
also refuses `useQuery` in a component in every folder under `web/src` but a
named list, and from TYRE-514 on `useMutation` too. That covers the office
screens in `dashboard/`, `fleet/` and `admin/`, and each folder a later page
adds, from its first file. Three reads stay outside, each in a file of its
own: the odometer's "is this right?" question, the long list of a truck's
past inspections, and, until TYRE-530, the form that moves a tyre. Capture is
not moved. Its outbox already does this job for a harder case.

**What was weighed.** Three designs, and why this one, are in
`docs/superpowers/specs/2026-12-office-redesign/09-target-structure.md`. A
working sketch with 84 tests stands beside it. A layer between the query
library and the pages stays refused, for the reason under Option B.

**Its real downside:** a save asks again for everything on screen, where a
correct list would ask for less. The old lists were not correct, and nothing
failed when they were wrong.

TYRE-531 builds the reads and TYRE-514 the saves. Until they merge, the
Decision above describes the code.

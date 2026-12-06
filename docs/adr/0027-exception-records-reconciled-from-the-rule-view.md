# ADR-0027: Exception records are reconciled from the rule view by one pass

- **Status:** Accepted (owner, 6 Dec 2026, U265, TYRE-243 comment 14456)
- **Date:** 2026-12-06
- **Deciders:** Rourke
- **Related:** TYRE-243 (this record) · ADR-0014, ADR-0025 · owner ruling
  U264 · FR-EXC-001, FR-EXC-002, FR-EXC-006, FR-EXC-010, FR-EXC-011,
  FR-AUD-001, NFR-PRF-008, Appendix H.3 criterion 3 · spec
  `docs/superpowers/specs/2026-12-06-exception-lifecycle-design.md`

## Context

`app.v_exception` (000045) is the one implementation of the exception
rules. It judges each unit's latest inspection that is not voided and the
dashboard counts what it returns. It is only a list: nobody can say "I
have seen this", hand it to someone, record what was arranged, or close it,
and once the tyre is replaced the row is gone with no trace that it was
ever raised.

SRS §4.13 asks for a stored exception with an owner and an end: raised when
an inspection arrives (FR-EXC-001) and on a schedule (FR-EXC-002), one open
exception per rule and subject (FR-EXC-006), closed by the system when a
later event resolves it, with the event recorded (FR-EXC-010), and a
timeline of every change with actor and time (FR-EXC-011).

Four forces shape the choice.

- **The rules are written once.** A second copy of any rule predicate, in
  SQL, Go or TypeScript, is a second implementation that can drift
  (CLAUDE.md, Architecture).
- **An inspection is never lost.** Appendix H.3 criterion 3 is zero lost
  inspections, so whatever raises a record must not be able to refuse,
  delay past its bound or roll back the submit that carries the sheet.
- **The phone gives up at ten seconds** (`web/src/api/deadline.ts`), and
  evaluation has to fit inside what is left of that.
- **`app.submit_inspection` is a 520-line applied function** (000060), and
  000045 is on `develop`, so neither is re-created lightly.

## Options considered

### Option A: one reconciling pass

A single SQL function compares the tenant's stored records with what the
view says now and makes them agree: it closes what is resolved, refreshes
what persists and raises what is new. The same call runs after an
inspection is received, after a removal, a rotation or a void, and as a
daily job step. It is idempotent, so a missed or failed call is repaired by
the next one. The precedent is `app.generate_inspection_tasks`, the first
daily step.

**Its real downside:** an event's records lag its commit by one pass, and a
failed pass waits for the next event or the daily job at 22:15 UTC.

### Option B: a hook per event

A `PERFORM` at the end of `app.submit_inspection` and triggers on
`tyre_event` and `inspection`.

**Its real downside:** the evaluation runs inside the submit transaction,
so a fault in it refuses an inspection; adding one line means re-creating a
520-line function; each hook is its own copy of when a record closes; and
an edge that is missed is never repaired.

### Option C: keep the view as the list and store only what people add

A table of state, assignee and notes keyed by rule, subject and inspection,
joined to the view at read time.

**Its real downside:** a record vanishes with its view row when the tyre is
replaced, so there is no closed record, no recorded resolving event
(FR-EXC-010), nothing for §5.3's retention of closed exceptions, and no
raised time for the pilot's 48-hour measure.

## Decision

We will reconcile stored exception records from `app.v_exception` with one
idempotent pass, run after the event's own commit and as a daily step, and
read each record's timeline from the audit log.

## Consequences

**Good:** no rule predicate is copied; the pass reads the view's verdicts
and never re-judges a figure. A missed, failed or timed-out pass is
repaired by the next one, so the daily step is the net for every other
caller. The submit transaction is untouched, so a fault in evaluation
cannot cost an inspection. The timeline needs no new table: the audit log
is already append-only, written by one trigger function and indexed by
entity (ADR-0014).

**Bad:** a raw `app.submit_inspection` call outside the API raises nothing
until the next pass. Every pass re-reads the whole tenant through the view,
since the view's `lr` CTE is referenced by every rule branch and a vehicle
filter would not make the read cheaper; on a large tenant that read is
TYRE-256's, parked post-POC. The after-event pass adds its time to the
submit's response.

**Revisit when:** a rule in the view becomes time-based, so a record could
raise or clear with no event behind it, or a tenant's pass takes longer
than one second.

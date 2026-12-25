# ADR-0013: The write-surface contract

- **Status:** Accepted
- **Date:** 2026-08-28

## Decision

1. **A write with no rule of its own is a plain insert or update in Go.** A write with a rule
   is an SQL function. A rule that the schema lacks is added to the schema, not to Go. There
   is one exception. The table of what each role may do is in Go, so a write that depends on
   what a named person may do checks it with `auth.Holds`, inside the write's transaction.
   One SQL function names roles, `app.exception_assignees`.
2. **`tenant_id` on an insert comes from `app.current_tenant_id()`,** never from the request.
   The policy's `WITH CHECK` still judges the row.
3. **When a person can act on a clash, the constraint's name becomes a code.** The map is
   `conflictCodes` in `api/internal/httpapi/refusal.go`. A name it does not hold answers
   `conflict`, so the constraint's name never leaves the API.
4. **A form may show a message that we wrote,** in Go or with a `TY` code. It never shows
   Postgres's.
5. **Go checks the shape of a request, before the transaction opens.** That means a missing
   field, an id or a date that does not parse, or text that is too long. It never checks a
   rule, a threshold or a rate. Let the cast judge an enum. Keep a Go list only when Go must
   refuse a value the enum holds, or the form needs the field named, and add it to
   `TestEnumMirrorsMatchTheLiveSchema`.
6. **No tenant route creates a `PLATFORM_ADMIN`.** The handler refuses the role. The schema
   would refuse it too, but with an answer that cannot name the field at fault.
7. **No endpoint deletes a person, a truck or a record of fact.** Leaving is
   `active = false`. The tag on a truck is the one link that may be removed. Any other link
   needs its own decision and an audit entry.
8. **A create answers 201 with the new id.** A repeat that finds the row already there
   answers 200.
9. **A write that a person can send twice takes an idempotency key.**
10. **Only someone who manages the whole fleet moves a unit to another depot.** A person tied
    to depots names one of their own when they create a unit, and cannot change it later.

## Why

- A function that only repeats a constraint is a second place for the rule to be wrong. A
  check before the insert loses a race with the index that it copies. So the rule stays in
  the constraint, and Go only gives the refusal a name.
- A handler that never holds a tenant id cannot send the wrong one.
- A save whose answer is lost may still have landed. The person sees a failure and presses
  the button again.
- A unit with no home depot is hidden from every depot manager, who are the people most
  likely to notice it. Only someone who sees the whole fleet can make one.

## What this rules out

- A function or a trigger written only to rename a constraint's error.
- A pattern for fleet numbers. They are free text (FR-VEH-003).
- An email address that must be unique across all fleets. A driver may work for two customers.
- A list of fleets to choose from at sign-in. It would show a person's other employers. The
  fleet comes from the account that signed in (ADR-0016).

## Still to do

No office write takes an idempotency key yet. Only the phone's inspections and photographs
carry an id of their own. TYRE-462 designs the key.

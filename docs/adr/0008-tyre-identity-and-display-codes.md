# ADR-0008: Tyre identity and display codes

- **Status:** Accepted
- **Date:** 2026-08-22

## Decision

A tyre's identity and the code on its sidewall are two things, stored apart. The identity is
`app.tyre.id`. It never changes, is never used again and is never shown as the tyre's name.
The code is `display_code`, in whatever form the tenant brands.

1. **A code is unique among a tenant's active tyres only.** A tyre that was scrapped, sold
   or lost frees its code.
2. **Branding is a dated event.** A code is looked up with a date, and finds the tyre that
   carried it on that date (`app.tyre_for_code`).
3. **A lookup may match two tyres. Show both, never choose.** It happens when a replacement
   is received with a date before the old tyre was recorded as gone. Two tyres in the yard
   can also carry one code, though the register refuses the second. Receiving it names the
   clash, and a person settles it.
4. **The tenant chooses who makes the codes** (`display_code_policy`). Under `GENERATED` the
   platform issues them in sequence, such as `BAC-04217`, and refuses a typed one. The tyre
   is then `brand_pending` until somebody records that the code is on the sidewall. Under
   `FREE` the person receiving the tyre types the code that it already carries.

A sequence is what we recommend, because the code then says nothing about where the tyre is.

## Why

- Cost per kilometre, wear and casing value all depend on knowing which tyre a reading
  belongs to.
- Fleets brand to their own rules, and some use the unit's licence number and the position.
  Such a code goes stale when the tyre is rotated, and comes back when the position gets a
  new tyre.
- A code as the key lost because it would refuse that new tyre. Using the old row again
  would join two tyres' lives into one and spoil every figure built on them.
- A suffix added to a repeated code lost because it would exist only in the database. The
  driver would read one code and the system would hold another.

## What this rules out

- Finding a tyre by its code without a date.
- A unique key on the code across all time.
- Any rule about the form of a code that a tenant types.
- Guessing from a position inside the code that a tyre was moved. A driver who finds the
  wrong tyre says so with "Not the tyre I expected".

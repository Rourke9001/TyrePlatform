# ADR-0027: Exception records are reconciled from the rule view by one pass

- **Status:** Accepted
- **Date:** 2026-12-06

## Decision

`app.v_exception` is the one implementation of the exception rules.
`app.evaluate_exceptions()` makes the stored records agree with it: it closes
what is resolved, refreshes what persists and raises what is new. It can be
run again at any time.

- The API runs it after a submit, a void, a removal and a rotation, once the
  event has committed, with a limit of three seconds. The daily job runs it
  for every active fleet.
- A pass that fails or times out is logged and changes nothing in the answer
  the request already owes. The next pass repairs it.
- It binds no person, so its closes read as the system's and not as those of
  whoever sent the request.
- The guard on a record does not run the view again. A record closed as cleared
  while its condition still holds comes back at the next pass, as a new record.
- A record's timeline is its audit log. There is no second history table.
- The phone's capture warnings are the only copy of a rule that judges an
  inspection. SQL and Go never hold one, even for a sheet the view does not
  judge.

## Why

A view alone cannot be acknowledged, assigned or closed, and it keeps no
history once the tyre is replaced. An inspection must never be lost, so a
fault in judging it must not refuse or undo the submit. The phone gives up
after ten seconds, so the pass has to be short.

Hooks inside each event lost: a fault there would refuse an inspection, and a
missed one would never be repaired.

## What this rules out

- Evaluating inside the submit's transaction.
- A migration, handler or trigger that raises a record, or closes one for the
  system. A person closes one by hand through `app.close_exception`.
- Storing only the notes and joining them to the view at read time. A replaced
  tyre would leave no closed record and no raised time.
- A record that appears at the instant of the event. It lags by one pass, and
  a raw `app.submit_inspection` call raises nothing until the next.

Reopen this if a rule comes to depend on time alone, or if a fleet's pass
takes longer than a second: each pass reads the whole fleet, because every
branch of the view shares one read.

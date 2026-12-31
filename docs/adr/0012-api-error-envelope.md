# ADR-0012: The API error envelope

- **Status:** Accepted
- **Date:** 2026-08-28

## Decision

Every refusal the API writes is JSON with two fields, `code` and `message`. That includes the
router's own 404 and 405. A refusal that a form answers at its own fields adds a third, `detail`,
and the registry says what it holds.

1. **One code for each reason that a person must answer differently,** whichever layer finds
   it. On a submit, a unit that the person cannot see is `TY007` whether Go or the database
   refuses it, so two roles never learn different things about one unit. A client goes by the
   code, never by the sentence.
2. **A refusal the database raises for a rule of ours has a `TY` code.** The API passes on
   its code and its message unchanged, because we wrote the message for a person and it can
   carry the tenant's own setting. If no route should be able to raise the code, its status
   in the registry is null and it answers 500.
3. **Any other database error gets fixed words.** The caller never sees Postgres's message,
   its error code, or the name of a table or constraint.
   - A missing or impossible value answers 422, `invalid_submission`. So does every data
     exception, SQLSTATE class 22.
   - A clash with a row that exists answers 409, `conflict`, or a narrower code that a form
     can use (ADR-0013, decision 3).
   - A deadlock answers 503, `concurrent_change`.
   - Everything else is our fault, and answers 500.
4. **`api/internal/httpapi/refusal_codes.json` is the one list** of codes, their statuses and
   what they mean. The API reads a `TY` code's status from it, and tests hold it to the Go
   code, the live schema and the web.

## Why

- The phone keeps a captured inspection and sends it again after a 500 or a 503. It gives up
  on a 409, and on every 422 but `TY021`, a clock that runs ahead (ADR-0009). So a submit
  that can never succeed must not answer 500, and one that would succeed a moment later must
  not answer 409.
- Class 22 is taken whole because one code can come from a caller's value or from sums on
  stored data. A list of its codes was never complete, and each one missed was a submit that
  the phone sent for ever.
- A status alone cannot tell a second inspection of the same unit from any other clash. A
  driver would be told that a unit had been inspected when it had not.
- Sending Postgres's own codes lost because replacing a constraint with a trigger would then
  break every client.

## What this rules out

- A refusal in plain text, or one that skips `writeError`.
- A client that expects the envelope every time. A proxy in front of the API can refuse
  without one, so the web's `code` may be null.
- Explaining a `TY` code anywhere but the registry. A migration that raises one neither
  explains it nor cites the entry.

## Still to do

One place still goes by the sentence. `web/src/fleet/occurredOn.ts` reads the words of `TY014` to
tell a movement for an earlier day that gives no reason. The web already knows that refusal by a
code of its own, `TY040`. Once the database raises it, the words go.

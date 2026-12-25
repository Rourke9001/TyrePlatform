---
description: Write an architecture decision record
argument-hint: <short title of the decision>
---
Write an ADR for **$ARGUMENTS**, before the code that depends on it. If an existing ADR
covers the decision, edit that one instead.

Copy `docs/adr/0000-template.md` to `docs/adr/NNNN-short-title.md`, with the next free
number, and keep it to a page:

- **Context:** what makes this hard, not the answer.
- **Options considered:** at least two you would really take, each with its real downside.
- **Decision:** one active sentence.
- **Consequences:** what gets harder as well as what gets easier, and what would make us
  look again.

Add its row to the index at the end of `docs/architecture.md`.

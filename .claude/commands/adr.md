---
description: Write an architecture decision record
argument-hint: <short title of the decision>
---
Write an ADR for **$ARGUMENTS**, before the code that depends on it. If an existing ADR
covers the decision, edit that one instead.

Copy `docs/adr/0000-template.md` to `docs/adr/NNNN-short-title.md`, with the next free
number, and keep it under 80 lines:

- **Status** and **Date**.
- **Decision:** what we do, as it is today.
- **Why:** the reasons, the nearest other choice you would really have taken, and what it
  lost on.
- **What this rules out:** what gets harder or is no longer allowed, and what would make us
  look again.

Add its row to the index at the end of `docs/architecture.md`.

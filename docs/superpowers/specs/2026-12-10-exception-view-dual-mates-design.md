# The dual-mate rule reads the latest readings, not the whole history

Date: 2026-12-10. Ticket: TYRE-503 (bug, High). Status: approved by the owner on
10 Dec 2026 (U290). Requirements: FR-EXC-036 (the rule, unchanged), FR-EXC-001. It
reverses no ruling. It takes one named part of TYRE-256 and leaves the rest
parked.

## Intent

`app.v_exception` sometimes does not finish on 53 readings. CI's database job
then hits its 5 minute limit, and a fleet's exceptions stay out of date until a
later pass finishes. After this change the dual-mate rule costs what the fleet's
latest inspections cost to read, however long its history. No exception is
added, removed or changed, but for one edge that was wrong (The change).

## What is wrong

The FR-EXC-036 branch joins `app.v_dual_mate_difference`, which pairs the tyres
of every inspection the fleet has ever had, to `lr`, which holds each unit's
latest readings. `lr` is joined twice, once per tyre of the pair. Two faults
follow:

- **The hang.** When autoanalyze has reached only some of the tables, Postgres
  estimates one row for each side and recomputes the history's joins inside a
  nested loop over pairs of `lr` rows.
- **The cost.** With good statistics the branch still reads the whole history.
  TYRE-256 recorded this on 16 Sep 2026 as "the specific thing to fix there".

## What the measurements showed

All in a throwaway container from CI's image, as `app_login`, on 10 Dec 2026.
"Volume" is the `make db-volume` fleet after `ANALYZE`: 60 units, 24 months,
1,040 inspections. "Pass" is the second `app.evaluate_exceptions()` in one
transaction. "Hung" is section 92 on copies of databases where the unchanged
suite had hung, with a 30 second limit.

| Shape | View, volume | Pass, volume | Hung databases |
|---|---|---|---|
| Unchanged | 3.2 s | 3.9 s | fails on 3 of 3 |
| A. History computed once (`MATERIALIZED`) | 3.3 s | 3.8 s | passes 3 of 3 |
| B. As A, only each unit's latest inspection | 22 s | 26 s | passes 3 of 3 |
| **C. Paired from `lr` itself** | **0.12 s** | **0.37 s** | passes 3 of 3 |

Every shape returned the same 248 rows on the volume fleet, compared by a hash
of every column.

The unchanged pass takes longer than the 3 seconds the API gives it after a
submit (`api/internal/httpapi/evaluate.go`). At this PC's speed, a fleet with
that much history would have it cut off and left to the daily job.

## The change

Shape C, in migration 000077, which replaces `app.v_exception` with
`CREATE OR REPLACE VIEW`. Only the FR-EXC-036 branch differs. It joins `lr` to
itself once: the outer tyre to the inner tyre of the same inspection, unit,
axle and side. `lr` already carries `axle_number`, `side`, `slot` and
`governing_tread_mm`.

- The columns, their order and `security_invoker = true` stay as they are, so
  nothing that reads the view changes.
- The margin still comes from `dual_mate_warn_mm` at the inspection's own
  instant (rule 5), and the comparison is still at or above it.
- A pair with a missing tread reading still raises nothing.
- One edge is corrected. A sheet that reads one position code on two versions of
  a unit's configuration raised four rows, two of them pairing a tyre with
  another tyre's figure. It now raises the two correct ones (red team, round 1).
- The down file restores 000076's text.

`app.v_dual_mate_difference` stays. `app.v_dual_mate_ranking` reads it.

### The cost of this shape

What makes two tyres a pair is now written in two places: this branch and
`app.v_dual_mate_difference`. Check 2 below fails if they disagree. Shape A
keeps one definition, and also keeps reading the whole history on every pass.

## Checks

New suite section 93:

1. `app.v_exception` is built over an exact list of tables and views, by the
   catalogue's record, and `app.v_dual_mate_difference` is not on it. This fails on the old view
   whatever the statistics. A check that waits for the hang itself cannot be
   stable, because the hang depends on when autoanalyze ran.
2. The FR-EXC-036 rows equal the pairs `app.v_dual_mate_difference` gives for
   each unit's latest inspection at or above the margin. The case stages pairs
   below, at and above the margin, one with a missing tread reading, an older
   inspection whose pair must not raise, and a margin the fleet has changed.

Held already, and unchanged: checks 8 and 59 (19 exceptions, 11 urgent, 9 below
the threshold), check 8b (`security_invoker` on every view), and section 84
(the stored records equal the view's unresolved rows).

Before the PR:

- `scripts/provision-tenant.test.sh` step 17 runs 000077 up, down and up again
  as the stand-in for the Azure admin.
- The full suite passes 12 times in the throwaway container with autoanalyze set
  to run every 1 to 5 seconds, on copies of the template that hung, while the
  unchanged view hangs at least once in the same session. Unchanged, 5 of the 7
  such runs on 10 Dec hung.
- `make db-explain` on the volume fleet, before and after, goes in the PR body.
- `make check`, then CI's database job green without a re-run.

## Non-goals

- The rest of TYRE-256: the removal forecast, the estate and distribution views,
  and the row estimates under row-level security. It stays post-POC, with a
  comment that FR-EXC-036 no longer reads the history. The view still does, through
  `app.v_latest_unit_inspection`.
- The 3 second limit, the daily job and the API. No Go or web code changes.
- CI's 5 minute limit. Raising it would hide the next plan like this one.

## Release

Staging migrates itself when the PR merges (ADR-0028). Production takes it at
the next promotion. The migration replaces a view and writes no rows.

## Lead's calls

| # | Call | Why |
|---|---|---|
| 1 | Shape C over the fix the ticket tried (A) | Both end the hang. C is also about 27 times faster on the volume fleet, and it removes the dependence on history that caused the hang |
| 2 | Not `MATERIALIZED` on `lr` | Postgres computes a CTE once when a query names it more than once, and every rule branch names `lr` ([PostgreSQL 16, 7.8.3](https://www.postgresql.org/docs/16/queries-with.html#QUERIES-WITH-CTE-MATERIALIZATION)) |
| 3 | A catalogue check, not a timed one | A time limit in the suite would fail on a slow machine and pass on a lucky one |

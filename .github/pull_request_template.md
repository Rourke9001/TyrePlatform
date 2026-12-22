## What and why

<!-- One paragraph. The Jira ticket has the detail; say what changed and why
     a reviewer should care. -->

Closes TYRE- <!-- one `Closes` line per key -->

## How it ran

Stages from `docs/how-work-runs.md`, How work runs. Delete the line a small fix or a
docs-only PR does not use, and say which one it is.

- Spec: `docs/superpowers/specs/`
- Red team: verdict, and the Critical/Important findings fixed and ruled on
- Small fix: the plan, in a few lines
- [ ] Code review: the run's review reports, or a separate session's `/review-pr` report; rounds run; no blocking finding open, and the Minor batch run if one was due (`docs/how-work-runs.md`, The review loop)

## Checks

- [ ] `make check` passes locally
- [ ] `make db-test` reports ALL CHECKS PASSED **as a non-superuser** (check 0 confirms this)
- [ ] **Migration:** CI's `Migration against the serving image` job runs the image that will serve this schema. A change that cannot keep that image working ships in two releases, and this body then carries a line that starts `Two-release change:` and holds nothing after the colon but the number of every migration the PR adds (`docs/runbooks/environment-release.md`, What this order rests on). Delete this line if the PR adds no migration.
- [ ] Requirement IDs cited in comments for any non-obvious rule, taken from the SRS in Confluence, never invented
- [ ] `/comment-audit` run over the branch diff; every comment states a constraint the code cannot, and reads per the Prose section of `docs/comments.md` (`/unslop`)

## The non-negotiables

Tick only what this change actually touches; delete the rest.

- [ ] **Tenancy**: new tables have RLS `ENABLE`d *and* `FORCE`d, with `USING` and `WITH CHECK`
- [ ] **Views**: every new view sets `security_invoker = true`
- [ ] **Connections**: tenant context is bound in the same transaction as the queries (`set_config(..., true)` in Go, `SET LOCAL` in a SQL script), never plain `SET`
- [ ] **Money**: `numeric`/`DECIMAL` end to end; no float anywhere near an amount
- [ ] **Immutability**: no new `UPDATE`/`DELETE` grant on readings, measurements, events or audit
- [ ] **Configuration**: no threshold, band or rate hard-coded
- [ ] **Capture speed**: this does not add taps or seconds to the driver flow (NFR-USE-001)

## Decisions

<!-- If this makes an architectural choice, link the ADR. If it makes one
     without an ADR, write the ADR first. -->

## Minors left open

<!-- One line each with file:line: an `introduced` or `on-path` Minor that
     the Minor batch's re-review found, or one a fixer reported not fixed.
     The merge accepts each, and close-out files them (U212). Delete the
     heading when there are none. -->

## Design audit candidates

<!-- One line per mechanism a review recommended `/design-audit` for: the
     mechanism, its files, the finding IDs and how many times it was
     fixed. A pipeline run's line adds its review reports after `report`
     and, when cap audits covered it, each audit's report, in order, after
     `audited`. A candidate is never a finding and never blocks the merge.
     Close-out files them on the standing ticket (U252). Delete the
     heading when there are none. -->

## Set aside

<!-- Findings this PR does not act on that are not bugs by the definition in
     `docs/how-work-runs.md`, Which bugs a branch fixes: nits, wording,
     untested paths that hide no bug, rejected alternatives, accepted trades,
     improvements that fail the schedule test, a Minor closed as not
     reproduced, and an `unrelated` Minor no ticket search found a home for.
     One line each with file:line. An `introduced` or `on-path` bug is fixed
     in this PR or listed under Minors left open, never here; an `unrelated`
     one is named under Decisions with its ticket (U191). -->

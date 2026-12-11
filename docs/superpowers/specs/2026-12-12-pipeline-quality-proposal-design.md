# Pipeline quality: stop defects before review, not after

Date: 2026-12-12. Ticket: TYRE-512. Status: **proposal, for the owner to
read and rule on item by item (U300)**. Nothing in the pipeline changes
until an item is approved. Every run before then uses the pipeline as it
stands. Builds on ADR-0018, ADR-0023 and `.claude/commands/pipeline.md`.

## Why

The owner is content with the pipeline's speed and token use: the TYRE-322
run cost $114.84 at list price against TYRE-240's $224 (TYRE-498 comment
14625). Its output quality was indifferent. The 11 Dec 2026 review read
TYRE-322's state directory (`.superpowers/sdd/2026-12-11-pipeline-TYRE-322/`)
and PR #295, and compared them with TYRE-448 (#282) and TYRE-168 (#293).

PR #295: 23 commits, 36 files, +3,653 lines.
- 10 commits are fixes after implementation: R1, R2, R1b, R4, R5, R8,
  IMP-2, CR-3, CR-6 and CR-1.
- Review 0 found 1 Critical, 1 Important and 15 Minor; re-review 1 found 7
  Minor, and the Minor batch's re-review 4 Minor.
- Two Minors were left open (MB-1, MB-2), and two mechanisms went to the
  design audit list.

The review stage found the right defects. They were made, or let through,
upstream of it:

1. **The spec began from a stale premise.** It was framed on the 21 Oct
   ruling (a fuel export, a three-column template). The owner corrected
   it three times in 20 minutes (`state.md`, Owner answers, 13:57Z to
   14:17Z), which took an SRS change (U293) and a narrowing (U294).
2. **The red team found the Critical, and the lead ruled it away.** Red
   team round 2's I1 said the trigger does not serialise two writers on one
   unit. The lead ruled it a known gap and raised TYRE-505 (`state.md`,
   Red team, round 2).
   - That breaks U191: an on-path Important finding is fixed on the branch
     and never ticketed.
   - It also inverts the lessons entry it cited (2026-11-25): "stop and
     move the rule to the table ... say so at the plan, not at the cap".
   - Review 0 raised it again as Critical, and the owner ruled the fix onto
     the branch (U295).
   - A lone fixer then wrote 000080 with no plan and no red team. That fix
     introduced CR-1, a deadlock against tyre rotation.
3. **The web panel had no state design.** 7 of the 10 fix commits are
   OdometerPanel fixes. The plan's Task 8 pinned the wording and the happy
   path only: nothing on an edit while a request is in flight, a live region
   mounted before its text, focus on error, or an empty date. The same
   classes recur: live-region or focus findings appear in 12 review reports
   across 9 runs (TYRE-491, 319, 325, 334, 243, 100, 448, 457, 322).
4. **Fixers fix the one instance, not the class.** Every finding marked
   introduced after review 0 traces to a fix commit or is a sibling of one:
   - CR-1 to the R1 fix, 61d778fe;
   - CR-3 to the R4 fix, 83c0218f;
   - CR-6 to the defect R8 fixed;
   - MB-1 to the panel re-fix, 25cd16d6;
   - MB-2 to b7e1132b.

   TYRE-448 shows the same pattern over five rounds (R1-2, R2-2, R2-5).
5. **The checkers read the SRS through the spec.** Review 0's verifier
   says the SRS parts are too large for the Confluence tools. R2 (DR-020's
   ceiling covers the reading after, not only the reading before) was a
   spec under-read that neither red-team round raised.

The control is TYRE-168: a configuration change with no async web form. It
had one Important finding in two rounds.

## How to read the items

Each item says what it rests on:

- **Run evidence:** the state directories and PRs above. Strongest.
- **Docs, read in full:** the Claude Code pages on sub-agents and agent
  teams (code.claude.com/docs/en/sub-agents and /agent-teams), read
  word for word on 11 Dec 2026. No page shows a date.
- **Docs, partial summary:** other pages (skills, hooks, costs) were read
  through a summary, not word for word. Weaker; re-read before building.
- **Session listing:** the `/code-review` skill's own description in a
  Claude Code session. Not on any docs page.

Each item also names the files it touches. Files under `.claude/` are ones
the auto-mode check has refused edits to before. Those edits need the
owner's own terminal, or a branch the owner commits.

## The items

### 1. A blocking red-team finding is fixed in the plan, never ticketed

- **Rests on:** run evidence (cause 2); U191.
- **Change:** in `.claude/commands/pipeline.md`, Red team step 3, an
  introduced or on-path Critical or Important finding is fixed in the plan.
  If the approved spec rules its fix out, for example by a non-goal, it
  goes to the owner as a red-team dispute, the same as review row C in
  `docs/how-work-runs.md`. The lead never turns one into a ticket.
- **Effect:** R1's design goes through the planner and red team round 3
  instead of a lone fixer, which would have prevented CR-1 and MB-2. Fix
  round 1 cost $7.45 for the fixer and $6.90 for the verifier and auditors.
- **Owner input:** none new. The review-0 stop at 17:34Z moves earlier, to
  the red team, about 15:30Z.
- **Risk:** low.
- **Files:** `.claude/commands/pipeline.md`, `docs/how-work-runs.md`.

### 2. A fixer fixes the class, and a structural fix gets a red team

- **Rests on:** run evidence (cause 4); Anthropic's engineering post on
  harness design for long-running apps (24 Mar 2026), which separates the
  agent doing the work from the agent judging it.
- **Change:** in the fixer brief:
  - Each finding's pattern is searched across the range (`rg`), and every
    instance is fixed and named in the report.
  - A finding that lands on a mechanism this branch has already fixed, or
    on a design audit candidate, gets a short state or lock-order table
    first, with one test per row, instead of a patch.
  - A blocking fix that adds a migration or changes locking gets one
    `plan-red-team` dispatch on the fix before the fixer runs.
- **Effect:** removes CR-3, CR-6 and MB-1 here, and R1-2, R2-2 and R2-5 in
  TYRE-448. One extra red-team dispatch, about $10, only when the trigger
  fires, against fewer rounds after.
- **Risk:** medium. More playbook text.
- **Files:** `.claude/commands/pipeline.md`.

### 3. A UI-state table in the plan and the red team

- **Rests on:** run evidence (cause 3).
- **Change:** every interactive component in a plan gets a table, and each
  row gets a test. The rows:
  - the states idle, checking, in flight, success and refused;
  - an edit during flight;
  - an unmount during flight;
  - focus on error;
  - the live region mounted before its text.

  The red team checks the table as its item 6 checks database edge cases.
  The checklist lives in one `docs/` file, with one pointer line in
  `web/CLAUDE.md`, which is at 191 of its 200 lines.
- **Effect:** removes R4, R5, R8, IMP-2, CR-3, CR-6 and MB-1 here, and
  CR-1 to CR-3 and R1-1 in TYRE-448. About 1k to 2k tokens more per agent
  that reads it.
- **Risk:** the checklist grows. The lasting fix is the shared
  form-outcome mechanism the TYRE-493 audit's candidate B is about. This
  item covers the gap until then.
- **Files:** `.claude/commands/pipeline.md` (the planner brief),
  `.claude/agents/plan-red-team.md`, a new `docs/` checklist, and
  `web/CLAUDE.md`.

### 4. The spec checks its premise and traces each SRS clause

- **Rests on:** run evidence (causes 1 and 5).
- **Change:**
  - The Product questions message opens with one paragraph: what this
    builds, the value to the user, and the data source as of today, checked
    against later rulings. It adds no stop (U195, U260).
  - The builder check and the red team map every clause of each cited SRS
    row to a spec decision.
- **Conflict to rule on:** the lead's SRS extract (a subagent already makes
  one, $1.55) could be saved in the state directory for the checkers to
  read. CLAUDE.md says to read requirements from Confluence, never from a
  local copy. That half goes only if the owner rules a same-run quote, with
  page versions, deleted at close-out, is not a "copy". Otherwise drop it,
  and the checkers keep reading through the spec.
- **Effect:** removes the U293 and U294 churn, and probably R2. Likely less
  red-team reading.
- **Files:** `.claude/commands/pipeline.md` (Triage and Spec),
  `.claude/agents/plan-red-team.md` (item 2).

### 5. The review reports every finding, not the first ten

- **Rests on:** review counts across 66 reviews, and the session listing.
  - Six reviews returned exactly 10 findings and none returned more:
    TYRE-448 rounds 0 to 2, TYRE-473 rounds 0 and 1, and TYRE-481 round 0.
  - The `/code-review` skill's listing says `--max-findings all` lifts the
    limit.
  - The docs page does not give the default limit. 10 is inferred from
    the counts.
- **Change:** `scripts/pipeline-review.sh` passes `--max-findings all`
  instead of `default`. Its test pins it.
- **Effect:** the whole defect set arrives in review 0, so related fixes
  land together. More verifier work per round, fewer rounds.
- **Risk:** more noise for the verifier to drop.
- **Files:** `scripts/pipeline-review.sh`, `scripts/pipeline-review.test.sh`.

### 6. `*.tsbuildinfo` is ignored

- **Rests on:** run evidence. The fixer's `npx tsc -b` wrote a
  `tsbuildinfo` file, and the run stopped for the owner at 18:42Z on a
  dirty tree. `git check-ignore` confirms the file is not ignored on
  `develop`.
- **Change:** one `.gitignore` line.
- **Effect:** removes an owner stop.
- **Risk:** none.
- **Files:** `.gitignore`.

### 7. Background subagents instead of an agent team (spike first)

- **Rests on:** docs, read in full. The agent-teams page says: "For
  sequential tasks, same-file edits, or work with many dependencies, a
  single session or subagents are more effective". The sub-agents page
  says `SendMessage` "doesn't require agent teams to be enabled", that
  "Resumed subagents retain their full conversation history", and that a
  background result arrives "as a completion notification".
- **Change:** the planner and implementer run as background subagents
  resumed with `SendMessage`. Each agent's id is recorded in the state file
  (`docs/lessons.md`, 2026-08-26).
- **Deletes:**
  - `pipeline.md`'s Teammates machinery;
  - `scripts/pipeline-wait.sh` and `scripts/pipeline-snapshot.sh` and
    their tests;
  - the 77 wait lines in a run's state file.
- **Also unblocks TYRE-499:** the agent-teams page says spawning teammates
  needs an interactive session.
- **Conflict to rule on:** this contradicts ADR-0018's and ADR-0023's
  premises, so the ADRs are amended first, and only after one spike run
  shows it works on the installed Claude Code.
- **Effect:** fewer lead wake turns on a context of about 350k tokens;
  a smaller lead context.
- **Risk:** medium. A finished agent can no longer ask mid-task; it returns
  with its question and is resumed.

### 8. Per-task implementation with a per-task review (with 7's spike)

- **Rests on:** docs, read in full. The agent-teams page now says an
  in-process teammate's own subagents run in the foreground. ADR-0023's
  "Revisit when" was written on a 2.1.319 spike, and 2.1.345 is installed.
- **Change:** the implementer runs `superpowers:subagent-driven-development`,
  which `docs/how-work-runs.md` stage 4 already names as the default
  outside `make pipeline`.
- **Effect:** R5, R8 and IMP-2 would likely be caught at Task 8's review,
  instead of at review 0 over 3,653 lines. Tokens roughly neutral: more
  reviewers, smaller contexts than a 427k to 565k implementer.
- **Conflict to rule on:** ADR-0023.
- **Risk:** medium. The lead must take replies as a path plus a STATUS line.

### 9. The red team in two lenses

- **Rests on:** docs, read in full. The agent-teams page says: "A single
  reviewer tends to gravitate toward one type of issue at a time."
- **Change:** two parallel red-team dispatches, each reading only what its
  lens needs:
  - database, rules 1 to 3, concurrency and the SRS;
  - web states, accessibility and the capture target.
- **Effect:** targets R2 and the web classes; pairs with items 3 and 4.
  Roughly neutral on tokens: two contexts instead of one of 386k to 448k.
- **Risk:** an edit under `.claude/agents/`.

### 10. The playbook as a skill with stage files

- **Rests on:** docs, partial summary only (skills: keep the main file
  under 500 lines, and supporting files load when needed).
- **Change:** `.claude/commands/pipeline.md` (1,039 lines) moves its Review
  loop, Close a round, Hand-over, failure handling and state template into
  files read when each stage starts.
- **Effect:** speculative. The rules arrive near the point of use.
- **Risk:** a lead that skips a stage file. Re-read the skills page word for
  word before starting.

## Checked and not proposed

These were checked against the docs and are not worth adopting here:

- **Subagent `memory`:** it would be a second register beside
  `docs/lessons.md`.
- **`isolation: worktree`:** agents share one database (`docs/lessons.md`,
  2026-10-02).
- **A one-hour subagent cache:** it doubles each cache write. The planner's
  cold re-writes were 864k tokens.
- **Plan mode and opusplan:** the planner plus the red team is stronger.
- **Output styles:** they do not reach subagents.
- **Checkpointing:** it does not track Bash or subagent edits, and
  per-finding commits already do the job.
- **GitHub Code Review:** Team and Enterprise plans only.

One forward risk, from the partial summary: `--bare` may become the default
for `claude -p`. Bare mode skips CLAUDE.md, skills and hooks, which
`scripts/pipeline-review.sh` relies on. A check in `make pipeline-review-test`
that the review run loaded CLAUDE.md would catch it.

## Recommendation

1. **Approve items 1 to 6 as one PR.** They are text changes that answer
   the five causes directly.
2. **Spike items 7 and 8 together** on one large run in January, and amend
   ADR-0018 and ADR-0023 only if the spike holds.
3. **Do item 9** with item 3.
4. **Leave item 10** until the skills page is re-read.

After the PR, compare the next large run with TYRE-322 on four measures:
- review rounds;
- Critical and Important findings found at review rather than at the plan;
- fix commits after implementation;
- list-price cost.

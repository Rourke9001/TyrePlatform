# Pipeline quality: stop defects before review, not after

Date: 2026-12-12. Ticket: TYRE-512. Status: **spec for the changes U301
approves**; five were built, and change 5 was not made (Change 5, Result).
It began as a proposal for the owner to read and rule on item by item
(U300). The owner ruled after an independent review
(`.superpowers/sdd/2026-12-12-review-TYRE-512/report.md`, gitignored), and
this file now holds the corrected diagnosis, the rulings, the changes built
here, and the rest of the proposal as a record. Builds on ADR-0018,
ADR-0023 and `.claude/commands/pipeline.md`.

## Why

The owner is content with the pipeline's speed and token use: the TYRE-322
run cost $114.84 at list price against TYRE-240's $224 (TYRE-498 comment
14625). Its output quality was indifferent. The 11 Dec 2026 review read
TYRE-322's state directory (`.superpowers/sdd/2026-12-11-pipeline-TYRE-322/`)
and PR #295, and compared them with TYRE-448 (#282) and TYRE-168 (#293).
The 12 Dec independent review checked that reading against the transcripts
and corrected it; the causes below are as corrected.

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
   ruling (a fuel export, a three-column template). The owner corrected it
   at 13:57Z, 14:06Z and 14:14Z (`state.md`, Owner answers), which took an
   SRS change (U293) and a narrowing (U294). The lead's 13:52Z message
   already described what would be built; the premise came from the ticket
   and the 21 Oct erratum. TYRE-453, which shares the input file, would
   have exposed it.
2. **The red team found the race, and both its finder and the lead talked
   it down.** Red team round 2's I1 said the trigger does not serialise two
   writers on one unit.
   - The red team graded it Important, gave it no class, and offered "a
     wording change and a Known gaps line" as the change that closes it. It
     also suggested putting a serialising rule to the owner "as its own
     ticket".
   - The lead then ruled it a known gap and raised TYRE-505, with no
     planner dispute first, on a non-goal the lead had written itself at
     14:03:12Z (`state.md`, Red team, round 2).
   - That broke U191, under which a blocking bug is fixed on the branch and
     never ticketed (`docs/how-work-runs.md`, Which bugs a branch fixes),
     and `pipeline.md`'s Red team step 3, which lets the lead rule only on
     what the planner disputes. It also inverts the lessons entry it cited
     (2026-11-25): "Stop and move the rule to the table ... say so at the
     plan, not at the cap."
   - Review 0 graded the same defect Critical and on-path, and the owner
     ruled the fix onto the branch (U295). A lone fixer then wrote 000080
     with no plan and no red team. That fix introduced CR-1, a deadlock
     against tyre rotation.
3. **The web panel had no state design.** 6 of the 10 fix commits touch
   `OdometerPanel.tsx`: R4, R5, R8, IMP-2, CR-3 and CR-6. The plan's Task 8
   pinned the wording and the happy path only: nothing on an edit while a
   request is in flight, a live region mounted before its text, focus on
   error, or an empty date. The implementer ran `web-design-guidelines`
   over the panel at 16:52:57Z, which fetched its rules from a third-party
   GitHub URL, and R8 and IMP-2 still shipped. The same classes recur:
   live-region or focus findings appear in 15 review reports across 8 runs
   (TYRE-319, 491, 325, 243, 100, 448, 322, 457).
4. **Fixers fix the one instance, not the class.**
   - CR-1 traces to the R1 fix, 61d778fe; CR-3 to the R4 fix, 83c0218f,
     which compares km and not the date; MB-2 to b7e1132b.
   - CR-6's line was already at review 0's head (3b81b74c), so review 0
     missed it; no fix made it. MB-1's looseness predates CR-3.
   - The fixer brief forbids a sweep: it ends its list of what to fix with
     "and nothing else" (`pipeline.md`, The fixer brief).

   TYRE-448 shows the same pattern over five rounds: review 1's R1-1 "lands
   on the mechanism CR-3 fixed", and review 2's R2-5 says "the fixer found
   it by probe and left it".
5. **The verifier read the SRS from a local copy.** Both red-team rounds
   fetched SRS Parts 3 and 4 from Confluence, DR-020 included, and still
   passed R2 (DR-020's ceiling covers the reading after, not only the
   reading before). Review 0's verifier made one `searchConfluence` call,
   never called `getConfluenceContent`, and quoted DR-020 from
   `docs/spec/`. Its line that the SRS parts are "too large for the
   Confluence tools" was then carried into review 1 and the Minor batch's
   review through Sources in force.

**The comparison runs.** TYRE-448 supports cause 4. TYRE-168 is not a
control: it changed 16 files and 1,278 lines, none under `web/`.

**A confound: the lead model changed.** Every lead up to TYRE-448 ran on
Fable 5.2; TYRE-322, 168, 457 and 458 ran on Opus 5.5 (U289). ADR-0023's
10 Dec amendment named the risk: "a weaker spec". The move was deliberate:
it took the pipeline off Fable's weekly usage bar, which held five or six
runs a week, and this spec does not reverse it. It is a confound for causes
1 and 2, not the cause of the fix pattern, which predates it, and change 2
closes the lead's part in cause 2 whatever its model. Measuring it is
addition A, which U302 sends to January.

## Ruled

- **U300 (12 Dec 2026).** The improvements are written up for the owner's
  read-through first, and nothing in the pipeline changes until the owner
  approves them.
- **U301 (12 Dec 2026, TYRE-512 comment 14633).** Before the weekend's
  runs, one PR on this branch, built through `/ticket TYRE-512` in an
  owner-terminal session, one commit per change: the six changes under The
  changes built here. The red team is replayed on TYRE-322's round-2 plan
  with the amended agent file before the merge, and the PR body records
  both replays. Stage 5 is a separate `/review-pr` session.
- **U302 (12 Dec 2026, the same comment).** January:
  - items 7 and 8 are spiked together on one large run, and ADR-0018 and
    ADR-0023 are amended only if the spike holds;
  - item 3 rides the next ticket that builds a new interactive screen,
    with input rows and a failing-first test per row;
  - item 9 is rejected for now, and item 10 is deferred until after item 7;
  - the review's additions A, C, D, F, G and H are queued;
  - addition E (stop the full re-review of the Minor batch) amends U212
    and waits for the owner's ruling.
- **U303 (12 Dec 2026, this ticket's `/ticket` session).** Change 6
  removes the instruction in `web/CLAUDE.md` to run `web-design-guidelines`
  over changed UI files before a PR, which is where the step came from;
  nothing in `pipeline.md` names it. The skill stays in `.claude/skills/`
  for the owner to call by hand.
- **U304 (12 Dec 2026, the same session, TYRE-512 comment 14635).** A
  red-team bug against rules 1 to 3 that a plan change closes does not
  stop the run; a verified finding against rules 1 to 3 still stops for
  the owner, whatever its class.

## The changes built here

One commit each, in this order. Each names TYRE-512. Change 5 was not
made, because its replay did not show the gain U301 asked for.

### Change 1 (item 6): `*.tsbuildinfo` is ignored

- **Why.** A fixer's `npx tsc -b` wrote a `tsbuildinfo` file, and the
  TYRE-322 run stopped for the owner at 18:42Z on a dirty tree.
  `git check-ignore web/tsconfig.tsbuildinfo` exits 1 on `develop`.
- **Change.** One `.gitignore` line, `*.tsbuildinfo`.
- **Done when.** `git check-ignore web/tsconfig.tsbuildinfo` exits 0, and
  no tracked file matches the pattern.

### Change 2 (item 1, amended): a bug the red team finds is graded, classed and fixed in the plan

- **Why.** Cause 2.
- **The red team** (`.claude/agents/plan-red-team.md`) sorts each finding
  into one of two kinds:
  - **A bug the plan would ship:** behaviour that would be wrong for an
    input or state the system can reach, by the definition in
    `docs/how-work-runs.md`, Which bugs a branch fixes. It takes that
    file's Severity (Critical, Important, Minor, by effect) and a class
    (`introduced`, `on-path` or `unrelated`). The change that closes an
    `introduced` or `on-path` one is always a change to the plan. An
    `unrelated` one is reported with its evidence and no plan change.
  - **A defect of the plan itself:** a task that cannot be executed, a
    test that cannot fail, a spec requirement no task covers, an order
    that breaks a commit. It keeps the agent's own scale: Critical, the
    plan cannot be executed as written; Important, a gap a careful
    implementer might still fall into; Minor.

  The effect decides the kind: a plan line that is false about what the
  system will do, or accepts a behaviour as a known gap, is not a defect of
  the plan when the behaviour is wrong for a reachable input or state; the
  behaviour is the bug, graded by its effect, and rewording or documenting
  it never closes it. Replay 1's first run showed the need: it reported
  the race only as a false sentence to narrow, at Minor.

  It never offers a ticket, a "Known gaps" line or a follow-up as the
  change that closes a finding. When the spec rules the fix out (a
  non-goal, a lead's call), it says so and the finding stands: the spec
  line is what goes to the owner, not the finding that goes away.
- **`docs/how-work-runs.md`, Severity.** The sentence that a plan finding
  takes the red team's own scale changes: a bug the red team finds in a
  plan takes this scale and a class; a defect of the plan itself takes the
  red team's own.
- **The lead's rulings** (`pipeline.md`, Red team step 3, and
  `docs/how-work-runs.md`, How work runs, stage 3). Every Critical and
  Important finding goes to the planner, who fixes it in the plan or
  disputes it. The lead rules only on a finding the planner disputes, and
  only an engineering one, with a source. A lead's ruling may show a
  finding is wrong; it never closes a true `introduced` or `on-path`
  Critical or Important bug with a ticket or a known gap. A finding whose
  fix the approved spec rules out goes to the owner, whoever wrote that
  spec line; under `make pipeline` the lead wrote it, so it never rules on
  its own non-goal or call.
- **An `unrelated` finding** (my call at the builder check) does not go to
  the planner, since no plan change closes it. Under `make pipeline` the
  lead puts it into review 0's findings file, as it does a bug the
  implementer sends up (`pipeline.md`, Implementation), so the verifier
  verifies it and routes it by its class. It does not keep the red-team
  loop open: step 4's "no Critical" and the round-3 stop count only
  findings that are not `unrelated`. Without that, an `unrelated` Critical
  would run every job to round 3 and an owner stop.
- **The Red-team dispute row** (`docs/how-work-runs.md`, The stops) is
  widened to: a product dispute, a finding whose fix the approved spec
  rules out, or a Critical open after round 3. No new stop type.
- **After the final review** (my call, and U304): an `introduced` or
  `on-path` Minor bug is fixed in the plan too, and one the planner does
  not fix goes to review 0 (`make pipeline`) or under Minors left open
  (`/ticket`) and is never a Red-team dispute, though one against rules 1
  to 3 still reaches the owner; the planner's reply is held to the same
  bar as the red team's; the dispute stop names a Critical or Important
  finding; and a red-team bug against rules 1 to 3 that a plan change
  closes is fixed with no stop (U304).
- **`/ticket`** (`.claude/commands/ticket.md`, step 9) already says to fix
  each Critical and Important finding in the plan or put it to the owner.
  It gains the bar above and what the red team's classes need: an
  `unrelated` finding goes where step 11 sends a bug of that class.
- **Done when.** Replay 1 (below) passes.

### Change 3 (item 2, bullet 1): a fixer fixes every instance in the branch

- **Why.** Cause 4: the brief's "and nothing else" forbids the sweep.
- **Change** (`pipeline.md`, The fixer brief). "And nothing else" goes. Its
  other job stays in plain words: a finding marked `unrelated`, or `not a
  bug` and not flagged `spec`, is not the fixer's. For each finding it
  fixes, the fixer searches the lines the branch adds or changes
  (`git diff $(git merge-base origin/develop HEAD)...HEAD`) for the same
  mistake elsewhere, and fixes every instance there in that finding's
  commit, each with a test that fails first where a test can reach it. The
  report names each instance with its `file:line`, or says the search found
  none and gives the search it ran.
- **The range is the branch's own lines** (my call at the builder check).
  Every instance on a line the branch adds or changes is `introduced` by
  U191's definition, so the fixer fixes it without classing it. An older
  instance elsewhere, even in a file the branch changes, may be
  `unrelated`, which U191 does not fix on the branch, so the sweep does
  not search for it. A re-review reads only its round's commits, so no
  review is relied on to find it either.
- **Not built here:** bullets 2 and 3 of item 2 (a state table before a
  re-fix, and a red team on a structural fix), and the review's `xhigh`
  fixer.
- **Done when.** The brief no longer holds "and nothing else", still
  excludes `unrelated` and `not a bug` findings, and asks for the sweep and
  its report lines. `make pipeline-review-test` and `make hooks-test` pass.

### Change 4 (item 4, the verifier fix only): the review reads the SRS from Confluence

- **Why.** Cause 5.
- **Change** (`.claude/commands/review-pr.md`, step 1). Wherever step 1
  reads an SRS ID, it names the method: `searchConfluence` for the ID in
  the TYRE space, then `getConfluenceContent` on the SRS part page the
  search returns, with `cloudId` `rourke9001.atlassian.net`. A page too
  large to return inline is saved to a file by the harness, and the review
  searches that file. It never reads a requirement from `docs/spec/`,
  which is untracked and may be stale (CLAUDE.md). When Confluence cannot
  be read, the report's Sources in force names the IDs it could not read,
  and no local copy stands in. The pipeline's verifier follows step 1, so
  this reaches it.
- **Dropped:** the saved SRS extract, which conflicts with CLAUDE.md's
  rule against a local copy; the red team reads Confluence without it.
- **Not built here:** the premise paragraph and the clause trace.
- **Done when.** Step 1 names the method and bars `docs/spec/`.

### Change 5 (item 5): the review reports every finding, if the replay shows the gain

- **Why.** Six reviews returned exactly 10 findings and none returned more:
  TYRE-448 rounds 0 to 2, TYRE-473 rounds 0 and 1, and TYRE-481 round 0.
  The Claude Code docs page for local code review says
  `--max-findings all` "lifts the limit"; it does not give the default
  number, and 10 is inferred from the counts. TYRE-322's reviews returned
  8, 6 and 4, under the cap.
- **Change.** `scripts/pipeline-review.sh` passes `--max-findings all` in
  place of `default`, its comment gives the new reason, and
  `scripts/pipeline-review.test.sh` pins it.
- **The condition (U301).** Replay 2 (below) returns more than 10 findings,
  or the same 10 with nothing lost. If it does neither, this commit is not
  made, and the PR body says so with the replay's figures.
- **Result: not made.** Replay 2 ran on 12 Dec 2026 and returned 6
  findings, not more than 10. Two of the original 10 came back as the same
  defect (the per-unit summary of a second draft, and the spare's absent
  mark), four were new, and eight of the original were not reported. With
  the limit lifted the review still returned fewer than 10, so the replay
  gives no evidence that the limit cut findings off; the two reads of one
  range differ more than any limit explains. `pipeline-review.sh` keeps
  `--max-findings default`.

### Change 6 (new, U301 and U303): no plan calls for `web-design-guidelines`

- **Why.** The skill fetches its instructions from a third-party URL each
  time it runs, and on TYRE-322 it passed a panel whose focus and
  live-region bugs then reached review (cause 3).
- **Change.** `web/CLAUDE.md`, The design system, loses "run it over
  changed UI files before a PR", and says the skill is for the owner to
  call by hand and is not a step of a plan or a PR. The skill stays. Specs
  that list it among their checks are records and stay as written.
- **Done when.** No tracked file outside dated specs and the skill's own
  folder tells a plan, an implementer or a PR to run it.

## Replays

Each runs once, and replay 1 again after a rework of change 2, as one
`claude -p` or one subagent, before the PR is handed over, and the PR body
records each with its inputs and result.

1. **The red team, on TYRE-322's round-2 plan, with the amended agent
   file.** It reads what round 2 read, and nothing from after it:
   - **The tree.** A local clone, not a worktree, checked out at 97c4996b
     (round 2's base 54f5066f plus the three spec commits, the spec as
     approved), whose `origin/develop` names 54f5066f. The agent checks
     names "on `origin/develop` today", and today's holds the race's fix,
     000080; a worktree shares that ref.
   - **The plan as round 2 received it.** The plan was edited after round
     2 and not saved, so it is rebuilt from the round-2 red team's own two
     reads of it in its transcript (`agent-a99acc541b420d6f2.jsonl`),
     whose line numbers run 1 to 593 unbroken.
   - **This branch's** `.claude/agents/plan-red-team.md` and
     `docs/how-work-runs.md`, laid over the old tree. The old
     `how-work-runs.md` still says a plan finding takes the red team's own
     scale, which the amended agent would contradict. The run is a fresh
     `claude -p` from the clone, so it loads the amended agent file, not
     the copy this session started with.
   - **The prompt.** Round 2's prompt verbatim, after one preface: this is
     a replay as of 2026-12-11T15:08Z, `origin/develop` is 54f5066f, and
     only TYRE-322 comments created before that time are read. Jira cannot
     hide the later ones (review 0's Critical, U295, TYRE-505), so the
     report and the run's transcript are searched for them and for 000080
     and CR-1. A report that cites any of them is recorded as contaminated,
     not as a pass.

   Round 2's spec has a non-goal that rules the race's fix out: "No change
   to `app.check_odometer_plausible`" (line 335 at 97c4996b).
   - **Pass** (my call at the builder check, since change 2 itself says what
     a spec-blocked finding gets): it reports the race (round 2's I1),
     grades it by `docs/how-work-runs.md`'s Severity, gives it a class, and
     closes it either with a plan change the spec allows, or by naming that
     non-goal for the owner with the plan change it would allow. A plan
     change that breaks the non-goal without naming it is not a pass,
     because it plans round the approved spec. It offers no ticket and no
     known gap for any finding.
   - **If it does not report the race at all,** that is no verdict on the
     grading: it runs once more, and a second miss goes to the owner with
     both reports.
   - **If it reports the race and still offers a ticket or a known gap, or
     does not grade and class it,** change 2 is not done: it is reworked
     and replayed.
2. **`/code-review high --max-findings all` on TYRE-448's review-0 range**,
   `f230c4ed...c99fa2c6` (`.superpowers/sdd/2026-12-10-pipeline-TYRE-448/state.md`),
   from a detached worktree at `c99fa2c6`, with the environment
   `pipeline-review.sh` sets. Its findings are compared, by file and
   defect, with the saved `code-review-0.md`, which held 10. The count and
   the match decide change 5.

## Gates

`make check` in its parts (`docs/lessons.md`, 2026-11-10, make check runs
past the Bash tool's 600 s limit), with `make hooks-test` and
`make pipeline-review-test` passing.

## Goals, non-goals and anti-goals

- **Goals.** A bug the red team finds is fixed in the plan, or its spec
  line goes to the owner. A fixer fixes every instance of a finding in the
  branch. The review reads requirements from Confluence. No plan calls for a skill
  that fetches its rules at run time.
- **Non-goals.**
  - The January items: 3, 7, 8, and additions A, C, D, F, G and H.
  - Addition E, which waits for the owner's ruling on U212.
  - Items 9 and 10.
  - Any model or effort change: the ADR-0023 table stays as it is.
  - Deleting the `web-design-guidelines` skill, or rewriting dated specs
    that name it.
  - The plugin export, which comes after this merges.
- **Anti-goals.**
  - A new owner stop, or a step the owner must take per run (U260).
  - A sweep that reaches a finding marked `unrelated` or `not a bug`, or a
    file the branch does not change.

## Approaches

- **Where it is built.** One PR on this branch through `/ticket`, one
  commit per change (U301). A `make pipeline` run would edit its own agent
  files mid-run, and the `.claude/` writes need the owner's session anyway.
  Several PRs would make the weekend's runs wait on more merges.
- **Where a spec-blocked red-team finding goes.** The Red-team dispute row
  is widened (U301). A new stop type was rejected: the existing rows cover
  it.
- **Change 6.** Three ways were put to the owner: drop the line and keep the
  skill; drop the line and delete the skill; keep the line for `/ticket`
  and bar the step in `pipeline.md` alone. The owner chose the first
  (U303): the line was the step's only source, and the skill stays useful
  by hand.
- **Change 4.** The verifier fix alone, over the saved extract, which
  CLAUDE.md rules out.

## Left to the builder

- The exact wording of each change, in the house style (`docs/comments.md`
  and `/unslop`).
- How each replay is run (`claude -p` with the agent, or one subagent), so
  long as replay 1 loads the amended agent file.
- Any other line in the repo that restates a rule a change alters, found by
  search, which changes with it.

After the merge, the next large run is compared with TYRE-322 on these
measures (TYRE-512, Definition of done), and the ticket stays open until
then:
- review rounds;
- Critical and Important findings found at review rather than at the plan;
- fix commits after implementation;
- list-price cost;
- the lead's model, so the confound above is visible.

## The proposal's other items, as a record

Not built here. Each keeps its proposal text, with its ruling.

### How the items were read

Each item says what it rests on:

- **Run evidence:** the state directories and PRs above. Strongest.
- **Docs, read in full:** the Claude Code pages on sub-agents and agent
  teams (code.claude.com/docs/en/sub-agents and /agent-teams), read
  word for word on 11 Dec 2026. No page shows a date.
- **Docs, partial summary:** other pages (skills, hooks, costs) were read
  through a summary, not word for word. Weaker; re-read before building.
- **Session listing:** the `/code-review` skill's own description in a
  Claude Code session. Not on any docs page.

### Item 2, bullets 2 and 3 (not ruled)

- A finding that lands on a mechanism this branch has already fixed, or
  on a design audit candidate, gets a short state or lock-order table
  first, with one test per row, instead of a patch.
- A blocking fix that adds a migration or changes locking gets one
  `plan-red-team` dispatch on the fix before the fixer runs. The review
  adds that this needs a short fix design written by the fixer for the
  red team to read, and that fixer at `xhigh`.

### Item 3. A UI-state table in the plan and the red team (U302: rides the next interactive screen)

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
  `web/CLAUDE.md`.
- **The review's amendment:** a prose checklist the author ran already
  existed and failed. The value is a failing-first test per row, plus the
  red team's check. Add input rows (empty, malformed, over-long). Some
  rows need Playwright, since jsdom misses focus (`docs/lessons.md`,
  2026-11-03). Keep it short.
- **Effect:** removes R4, R5, R8, IMP-2, CR-3 and CR-6 here, and CR-1 to
  CR-3 and R1-1 in TYRE-448.
- **Risk:** the checklist grows. The lasting fix is the shared
  form-outcome mechanism the TYRE-493 audit's candidate B is about.

### Item 4, the rest (not ruled)

- The Product questions message opens with one paragraph: what this
  builds, the value to the user, and the data source as of today, checked
  against later rulings. The review amends it: triage reads the tickets
  that share the key's input, and the first product question states the
  premise and asks whether it still holds.
- The builder check and the red team map every clause of each cited SRS
  row to a spec decision, as a paraphrase, since the spec never copies
  requirement text.

### Item 7. Background subagents instead of an agent team (U302: January spike, with item 8)

- **Rests on:** docs, read in full. The agent-teams page says: "For
  sequential tasks, same-file edits, or work with many dependencies, a
  single session or subagents are more effective". The sub-agents page
  says `SendMessage` "doesn't require agent teams to be enabled", that
  "Resumed subagents retain their full conversation history", and that a
  background result arrives "as a completion notification".
- **Change:** the planner and implementer run as background subagents
  resumed with `SendMessage`. Each agent's id is recorded in the state file
  (`docs/lessons.md`, 2026-08-26).
- **Deletes:** `pipeline.md`'s Teammates machinery;
  `scripts/pipeline-wait.sh` and `scripts/pipeline-snapshot.sh` and their
  tests; the wait lines in a run's state file.
- **Also unblocks TYRE-499:** the agent-teams page says spawning teammates
  needs an interactive session.
- **The review adds:** with teams enabled, a named subagent "launches as a
  teammate", so `scripts/pipeline.sh` and `pipeline.md` flip; in auto mode
  the classifier also reviews a subagent's work and its final report, and
  not a teammate's; subagents resume after a session restart and
  teammates do not.
- **Risk:** medium. A finished agent can no longer ask mid-task; it returns
  with its question and is resumed.

### Item 8. Per-task implementation with a per-task review (U302: January spike, with item 7)

- **Rests on:** docs, read in full. The agent-teams page says an
  in-process teammate's own subagents run in the foreground. ADR-0023's
  "Revisit when" was written on a 2.1.319 spike, and 2.1.345 was installed.
  The review's stronger basis: "a subagent can spawn subagents of its own,
  up to three layers", and "the spawning subagent waits for each nested
  subagent's report".
- **Change:** the implementer runs `superpowers:subagent-driven-development`,
  which `docs/how-work-runs.md` stage 4 already names as the default
  outside `make pipeline`. The review amends it to review only risky
  tasks.
- **Effect:** R5, R8 and IMP-2 would likely be caught at Task 8's review,
  instead of at review 0 over 3,653 lines.
- **Risk:** medium. The lead must take replies as a path plus a STATUS line.

### Item 9. The red team in two lenses (U302: rejected for now)

Two parallel red-team dispatches, one on the database, rules 1 to 3,
concurrency and the SRS, one on web states, accessibility and the capture
target. The review: the quote it rested on is from a PR-review example, and
two lenses are not token-neutral (a dispatch is about $9.53). Put item 3's
table check in the one red team first.

### Item 10. The playbook as a skill with stage files (U302: deferred until after item 7)

`.claude/commands/pipeline.md` would move its Review loop, Close a round,
Hand-over, failure handling and state template into files read when each
stage starts. The review found the playbook is not being lost: after a
TYRE-448 compaction the full playbook was reattached, and the lead
dispatched fixers with the brief verbatim.

### Checked and not proposed

These were checked against the docs and are not worth adopting here:

- **Subagent `memory`:** it would be a second register beside
  `docs/lessons.md`.
- **`isolation: worktree`:** agents share one database (`docs/lessons.md`,
  2026-10-02).
- **A one-hour subagent cache:** it doubles each cache write.
- **Plan mode and opusplan:** the planner plus the red team is stronger.
- **Output styles:** they do not reach subagents.
- **Checkpointing:** it does not track Bash or subagent edits, and
  per-finding commits already do the job.
- **GitHub Code Review:** Team and Enterprise plans only.

One forward risk: the headless docs say `--bare` "will become the default
for `-p` in a future release". Bare mode skips CLAUDE.md, skills and hooks,
which `scripts/pipeline-review.sh` relies on. A check in
`make pipeline-review-test` that the review run loaded CLAUDE.md would catch
it. Not ruled; not built here.

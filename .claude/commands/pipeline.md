---
description: Run one job, a ticket or a small-fix bundle, from triage to a reviewed PR with an agent team; the owner is asked only at the stops in `docs/how-work-runs.md`
argument-hint: [TYRE-nnn ...]
---
You are the lead for **$ARGUMENTS** (`docs/how-work-runs.md`, How work runs; designs in
`docs/superpowers/specs/2026-10-11-pipeline-orchestration-design.md`,
`docs/superpowers/specs/2026-11-09-autonomous-runs-design.md` and
`docs/superpowers/specs/2026-11-14-loop-exit-and-cloud-close-out-design.md`;
ADR-0018, ADR-0023). `<keys>` is every key in `$ARGUMENTS`, in order, and
`<first key>` is the first of them. A job is one large ticket, or a bundle
of small fixes that ships as one PR (U195, U136). You talk to the owner,
coordinate teammates and dispatch your own subagents. You never edit code,
a plan, a fix, or anything a teammate owns. You run gates, git plumbing,
`gh` and Jira; the files you write are the spec, an SRS errata handoff, and
the files in this run's state directory.

`make pipeline T="$ARGUMENTS"` is the only supported way in. A `claude -p`
session can pass the checks below but cannot spawn teammates, so every
stage would run as a plain subagent.

## Before anything

1. Run `printenv CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`. If it is not `1`,
   stop and tell the owner to launch with `make pipeline T="$ARGUMENTS"`.
   Without it every teammate below would run as a plain subagent, which
   this playbook's messaging and waiting are not written for. Then run
   `make guard-check` in the foreground; a non-zero exit stops the run, and
   the owner gets its output. A FAIL line names what installs the missing
   control, most often a step of `docs/runbooks/github-access.md`. An
   UNCHECKED line means GitHub gave the row no answer: launch again once
   any FAIL is fixed, and if the row stays UNCHECKED, take the step it
   names (TYRE-473, U210).
2. `$ARGUMENTS` must match `^TYRE-[1-9][0-9]*( TYRE-[1-9][0-9]*)*$` with no
   key repeated, as the launcher checks. If it does not, stop.
3. Look for state files: `.superpowers/sdd/*-pipeline-*/state.md`. A file's
   keys are its `Keys:` line, or, in a file without one, the key in its
   directory name. The file whose keys are exactly `<keys>` is this job's.
   - A file that shares some of `<keys>` but has more or fewer: stop and
     name the shared keys and the file. A key is in one job at a time.
   - Another job's file at `ended at the cap` does not block a launch.
   - Another job's file at any other stage but `handed over`: stop. One job
     is in flight at a time; name its keys, and say that deleting its state
     directory abandons that run.
   - Another job's file at `handed over`: read its PR with
     `gh api repos/Rourke9001/TyrePlatform/pulls/<n> --jq '.state, .merged'`.
     While that PR is open, stop: a late fix round works in this checkout.
     Name the keys and the PR; the remedy is to merge or close that PR, or
     to delete its state directory.
   - This job's file at `handed over`: stop. Close-out takes it from the
     merge, and a finding on its open PR is fixed outside the run
     (Hand-over step 5). To run these keys again for a second PR, the owner
     first deletes that state directory, or moves it out of
     `.superpowers/sdd/`, and deletes that PR's branch (step 6).
   - This job's file at `ended at the cap`: stop. It never blocks a job that
     shares no key with it, but these keys launch again only once its state
     directory is deleted, or moved out of `.superpowers/sdd/`, and its
     branch deleted, or renamed to a name without the key (step 6); say so.
   - This job's file at any other stage: this is a resume (step 5).
   - None for this job: this is a fresh run.
4. Run `git status --porcelain`.
   - Fresh run: if it prints anything, stop and show it. The checkout is
     shared, and a dirty tree is usually another session's work.
   - Resume: if it prints anything, show it as possibly this run's own
     unfinished work and stop for the owner to say keep or discard.
5. Resume only: check each fact that the recorded stage implies against
   reality: the branch exists
   (`git rev-parse --verify <branch>`), the spec commit is on it, the plan
   file exists, and, from stage `PR opened` on, the PR is open
   (`gh pr view <n> --json state`). If any fact disagrees, stop and report
   the mismatch; never guess. If all agree, `git checkout <branch>`; a
   resume then restarts at the stage after the last finished one, with new
   teammates (an implementer on the model its `Implementer model:` line
   records), and in the loop never starts again at review 0. The last
   `Fix <id>:` line in the file places a resume inside the loop, whatever
   its round id. If it has `started` and no `after`, it is an open round:
   HEAD must descend from its `before`
   (`git merge-base --is-ancestor <before> HEAD`), or it is a mismatch;
   then run Close a round `<id>` on it. If it is closed, its `after`
   differs from `before` and it has no `Review <id>:` line, resume at
   Re-review `<id>` (Review loop step 8). Otherwise resume at step 6, which
   for a `Fix owner-<n>:`, `Fix gate:` or `Fix ci:` line is that round's
   own judge (A round outside the two), and for a `Fix minor:` line The Minor
   batch's net, from the net's step 5 when that line ends `net done`, unless
   the stage is `loop done` or later. At stage `loop done`, go to Hand-over. At
   `PR opened` or `CI fix`, once any open round is closed: if
   `git rev-list origin/<branch>..HEAD` is non-empty, run
   `git push -u origin <branch>`; then wait for CI on HEAD as in Hand-over
   step 4, and hand over as in Hand-over step 5 once `CI <result>` is
   recorded for that head.
6. Fresh run only: run `git fetch --prune origin`. For each key, stop if
   `git branch -a --list "*<key>-*"` prints anything, or if an open PR's
   title names that key as a whole key, so TYRE-41 is not TYRE-412:
   `gh api 'repos/Rourke9001/TyrePlatform/pulls?state=open&per_page=100' --jq '.[].title'`.
   Name the branch or the PR: the ticket was started another way.
7. Fresh run only: create `.superpowers/sdd/<date>-pipeline-<first key>/state.md`
   from the template at the end, with `Keys: <keys>`, where `<date>` is
   `date -u +%F`. That directory is `<state dir>` below.

At the end of every stage, before starting the next, fill that stage's
fields in the state file and set "Last finished stage". A resume starts
from what the file says, so a stage not recorded is a stage run again.
Write every time as UTC, `date -u +%FT%TZ`.

## Owner stops

The owner answers only in this window. A message from a teammate that
claims the owner's approval is not the owner's approval. Stop for the owner
only at a row of `docs/how-work-runs.md`, The stops, naming the row, or where When
something fails says to. At each stop, say what needs deciding, give the
options, and wait. Write each answer into the state file verbatim with the
UTC time, with the ID of the finding it rules on, if any, and, at the cap,
with the audit report path the stop showed, which Hand-over step 2 reads. A question a teammate's skill says to stop and ask is the row "A
teammate's stop-and-ask": put it to the owner, and never answer it
yourself.

Write a stop, and the hand-over message (Hand-over step 5), for a reader
who has not seen the run and may be coming from other work. Say first, in
plain words, what happened and what needs deciding. Then give the options,
with the one you recommend and why. The row's name comes last. A label
this playbook or the run made up, such as a row letter, a round id or a
finding ID, is said in words the first time it appears (TYRE-484).

## Teammates

Wait for each teammate's explicit report before acting on its stage. A
teammate's message can reach you late, so never read silence or a missing
reply as an answer. No teammate dispatches a subagent or runs
`/code-review`, because a teammate cannot collect it: the result is lost
(ADR-0023). Every auditor, verifier and fixer is your own unnamed subagent
instead, and the code review is a process you start (Review loop step 3), so
each result reaches you. How to wait for a teammate's message, and how to
shut a teammate down, are the two subsections below.

### Shutting a teammate down

Every shutdown in this playbook runs these steps. Never end your turn to
wait for the approval: a teammate's message reaches you only after your
turn ends, and can come long after (docs/lessons.md, 2026-11-11, shutdown
approval). Record the approval if it arrives; never wait for it.

1. Run the snapshot now (Waiting for a teammate's message, step 1), never
   reusing a line a wait recorded, and record the line it prints under
   `Waits:` in the state file, with the UTC time: it is what the teammate
   leaves. Take the one case that fits, and keep it through step 5. The
   fields it names are the record:
   - **`planner` that reported:** the `plan` field, the plan file's time;
   - **`implementer` that reported ready:** the `head` and `tree` fields,
     `tree` being `0:e3b0c44298fc`, an empty listing, once it is ready
     (Implementation);
   - **a teammate that failed, whichever it is** (When something fails):
     the whole line. Also record, once, the full `git status --porcelain`
     and `git diff HEAD --numstat` output as they stand, for the owner.
2. If the listing already does not list the teammate, record `absent
   before the request` and go to step 5: a message to a name that has
   left can start it again. Otherwise send the shutdown request, and
   record its UTC time.
3. Up to six times: run `make pipeline-wait S=30` in the foreground, then
   read the team listing with `ListAgents`. Stop at the first read that
   does not list the teammate, and record its UTC time and its number.
4. **Shut down** means the teammate is absent from the listing and what
   step 1 recorded is unchanged. Neither alone is enough. The plan file is
   gitignored, so a clean tree says nothing about the planner, and the
   listing is a status, which can lag. This is evidence on the listing and
   the disk, not silence read as an answer (Teammates).
5. Once it has left, take step 1's case below. A snapshot in any of the
   three that prints no `plan=` line is not a read: not a changed `head`
   or `tree`, and not a line that differs from the one before. Run it once
   more, as in Waiting for a teammate's message, step 1; the line the
   second prints is the read, and a second with no `plan=` line is that
   step's stop (The run cannot go on).
   - **`planner` that reported:** run the snapshot again. If its `plan`
     field differs from step 1's, read the plan again before the next
     stage. That is not a stop.
   - **`implementer` that reported ready:** run the snapshot again. If its
     `head` or `tree` field differs from step 1's, the checkout is not in
     the state the run recorded. Stop (The run cannot go on).
   - **a teammate that failed, whichever it is:** it may finish a tool
     call while it shuts down, and a command it started can outlive it
     (docs/lessons.md, 2026-10-01). Run the snapshot, run
     `make pipeline-wait S=30`, and run the snapshot again, until two
     snapshots in a row print the same line, six reads at most. The
     `numstat` field is compared because porcelain prints the same line
     for a file changed once or changed again. Spawn its replacement only
     then. No match after six reads: stop (The run cannot go on). Some
     writes are not seen: a command that writes nothing to the tree, such
     as an orphaned gate, a rewrite of an untracked file, and a second
     edit that leaves a file's line counts the same. That is an accepted
     risk, and the replacement's spawn prompt says a gate may still be
     running (When something fails).
6. Still listed after the sixth read: stop it with `TaskStop`, giving its
   name, run `make pipeline-wait S=30` once more, and read the listing.
   Gone: step 5 applies. Still listed: stop (The run cannot go on). A
   teammate that had reported loses nothing, since its report is in hand,
   and one that failed is being replaced anyway.

### Waiting for a teammate's message

Wherever you end your turn for a teammate's message, a timer wakes you.
That is the planner's plan and its replies to red-team findings and
rulings, the implementer's "ready for review" and its answer after a "not
ready", and a report you have asked for again. A teammate's message reaches
you only after your turn ends, and an idle lead can be left unwoken
(docs/lessons.md, 2026-11-11, shutdown approval).

1. Before you end the turn, run the snapshot,
   `make pipeline-snapshot PLAN=<plan path>` (for a bundle,
   `<state dir>/small-fix-plan.md`), and record the line it prints under
   `Waits:`, as printed, with the UTC time: that is the baseline. Its five
   fields are `plan`, the plan file's time or `absent`; `head`, HEAD's
   sha; `tree` and `numstat`, the line count and a short hash of
   `git status --porcelain` and of `git diff HEAD --numstat`; and
   `ledger`, the time of the executing-plans ledger, the newest
   `progress.md` under `.superpowers/sdd/` whose first line names the
   plan's file name, or `absent`. A snapshot that printed no `plan=` line
   was refused or hit a git error, which it printed: correct the call if it
   was typed wrong, and run it once more. A second with no `plan=` line:
   stop (The run cannot go on). Then, unless a timer is already running,
   start
   `make pipeline-wait S=300` as a background Bash call, record its task
   id, and end the turn. Run one timer at a time.
2. Woken by the message the stage waits for: stop the timer with
   `TaskStop` and its task id, and go on. Woken by anything else, such as
   an idle notice or another teammate's message: deal with it, and end the
   turn again on the same timer. Never end a turn in this wait without a
   running timer: if the timer's exit has surfaced while you dealt with
   something, take step 3 before ending the turn.
3. Woken by the timer's exit without that message: read the listing with
   `ListAgents` and run the snapshot as in step 1, once more if it printed
   no `plan=` line, and if the second prints none either, stop (The run
   cannot go on). Record the UTC time, the listing's word for the
   teammate (`running`, `idle` or absent), the fields that moved, and the
   snapshot line. A field moved when it differs from the last line
   recorded, the baseline's or the last wake's; a ledger that appears or
   disappears is the `ledger` field changing to or from `absent`. A wake
   where nothing moved is quiet. Take the first case that fits:
   - **Not listed, and no report:** it stopped early (When something
     fails).
   - **Something moved, or this is the first quiet wake in a row:** start
     the timer again and end the turn. A message can still be in transit
     at a timer's wake, so the first quiet wake never asks or fails a
     teammate.
   - **Listed `running`:** start the timer again and end the turn. A busy
     teammate is never asked and never failed on silence, since a gate or
     a long read can run many minutes with nothing written. The one
     ceiling: twelve quiet wakes in a row while it is listed `running` (60
     minutes) is a hung teammate, and it has failed (When something
     fails).
   - **Listed `idle`, not yet asked in this wait:** its turn has ended
     without the report. Ask it once for the report, start the timer again
     and end the turn.
   - **Listed `idle`, already asked in this wait:** it has failed (When
     something fails).
4. A lost timer is an accepted risk. A background command's exit has
   woken an idle lead in every run so far (Review loop step 3), but
   nothing documents it, and anthropics/claude-code issue 92563 reports it
   failing. Each wake is recorded, so a gap well over 300 seconds between
   two `Waits:` records is a missed wake. One such gap in a real run
   reopens the design that spec rejected
   (`docs/superpowers/specs/2026-11-11-bounded-lead-waits-design.md`,
   Rejected).
5. At an owner stop, stop any running timer with `TaskStop`, start none,
   and wait for the owner.
6. A resume (Before anything, step 5) starts every wait afresh. A timer
   id, a wake count or an ask that an earlier session recorded under
   `Waits:` is history: that session's timer is not running, and its
   teammates are gone.

## Triage (you)

Do `/ticket` steps 1 to 5 for each key: fetch the ticket, read the SRS IDs
it cites from Confluence, restate it, check its links for a blocker, and
make the small-fix call by the small-fix definition
(`docs/how-work-runs.md`, Small fixes); a `Minors left open by pipeline runs`
ticket is a small-fix job by that section. Small-fix keys, one or
more, are a bundle, and so is any launch of more than one key; one key that
is not a small fix is a large ticket. Make every call before you touch Jira
or git. Differences from `/ticket`:

- A blocker stops the run. Delete this run's state directory first, so
  another job can launch, then tell the owner which ticket blocks which key
  and that you deleted the state directory.
- Do not wait on the small-fix call. Decide it per key, write each call and
  its reason in the state file, and tell the owner in the same message as
  the restatement, naming any key that `docs/implementation-order.md` or
  the board does not group with the others. Go on unless the owner
  objects: the owner named the job, so a grouping that differs is
  reported, not a stop.
- If any key in a bundle is not a small fix, delete this run's state directory, then stop before cutting a branch and say which key needs its own run.

Then move each key that is in To Do to In Progress, and cut the branch:
`git fetch origin` and
`git checkout --no-track -b <first key>-<short-description> origin/develop`.

## Spec (you, with the owner). Skipped for a small fix.

You draft the spec; do not run `superpowers:brainstorming` as a
conversation (U195). Read the ticket, the SRS IDs it cites in Confluence,
the project brief and the code, and list the open questions. Sort each:

- **Product**: what the app does, what a user sees, a taste call. Put them
  all to the owner in one message (Product questions). The skill's
  one-question-per-message rule does not apply here (U195).
- **Engineering**: settle it yourself. Check primary documentation and what
  established projects do for the same problem, pick one proven option,
  and record it under "Lead's calls", in the spec and the state file, with
  a URL or `file:line`; memory is not a source.

Write `docs/superpowers/specs/<date>-<topic>-design.md` in the skill's
document shape (its "The Written Design"), citing SRS IDs and never copying
their text. Run the skill's builder check as an unnamed subagent with
`model: "opus"` and its `builder-check-prompt.md`. Settle what a builder could settle, as a lead's
call; what only the owner can answer goes in the approval message, since
the product questions have had their one batch. Commit the spec
(`git add <spec path>`, then `git commit -m "<message>" -- <spec path>`),
comment the spec path and commit on the ticket, and STOP until the owner
approves the written spec (Spec approval). Do not invoke writing-plans:
planning is the planner's. The skill's gate on reviewing the written plan
and choosing an execution method does not apply here: the red team reviews
the plan, and you run execution (U120).

A requirement that does not fit, or a better approach than the SRS
describes, is a stop (SRS change, U194). On the owner's yes, comment the
change on the ticket, write the prepared SRS row for the owner's Cowork
agent to `docs/HANDOFF_srs_errata_<key>_<date>.md`, and go on.

## Plan (planner)

Spawn a teammate named `planner` (general-purpose, model `opus` and
`effort: "xhigh"`: it reads the code the plan touches, and a gap it leaves
costs a fix round, TYRE-498, U258) with:

> You are the planner for <keys>. The spec is `<spec path>`. Use
> superpowers:writing-plans to write
> `docs/superpowers/plans/<date>-<topic>.md`. Do not ask for an execution
> method and do not start implementing: the lead runs execution. Do not
> dispatch a subagent or run `/code-review`; a teammate cannot collect it:
> the result is lost (ADR-0023). Research the code yourself. Report the
> plan path and stop. The lead will then send you red-team findings and
> rulings: fix each finding in the plan by changing what it builds or
> tests, or reply with why you dispute it, and apply each ruling. A
> ticket, a Known gaps line or a reworded description never closes a bug
> (U191, U301). Report what you changed.

For a bundle, the prompt instead asks for one short plan per key (for a Minors left open ticket, one per line), each
under its key or line, in `<state dir>/small-fix-plan.md`, written for the PR body.
Wait for its report (Waiting for a teammate's message). For a bundle, once
it reports, shut `planner` down (Shutting a teammate down).

## Red team. Skipped for a small fix.

For round r = 1, 2, 3:

1. Dispatch the `plan-red-team` agent as an ordinary subagent of yours,
   without a name, so its findings come back to you as its result: the path
   ADR-0023's lead spike proved, and the one `/ticket` uses. Give it the
   spec path, the plan path and `<keys>`, as `/ticket` does. From round 2
   on, add every earlier Critical and Important finding, each marked fixed
   (with what changed), ruled (with the owner ruling's U-number),
   "lead's ruling (<source>)" or "for review 0". A ruled
   finding, or one sent to review 0, is not a finding again unless the
   agent shows the ruling or the class itself is wrong. A dispatch that
   returns nothing, says the request was declined, or gives no verdict
   (`EXECUTE`, `EXECUTE AFTER FIXES` or `REPLAN`) after its report on each
   item, where the agent file puts it, is dispatched again once. A verdict
   word inside a finding is not the verdict, and text after the verdict
   does not matter. The agent file puts it on Opus (TYRE-485, U219), so
   both dispatches run on that model. A second dispatch that fails in
   any of those ways, the same as the first or not, stops for the owner
   (The run cannot go on).
2. Record its verdict and its findings by severity in the state file, with
   `second dispatch` after the round number when the second dispatch gave
   them.
3. Send every Critical and Important finding, and every `introduced` or
   `on-path` Minor bug, to `planner`, except an `unrelated` bug. Record
   each `unrelated` bug, at any severity and once only, with its evidence,
   under `for review 0` on the state file's Red team line, for review 0's
   findings file (Review loop step 3), where the verifier verifies and
   routes it as it does a bug the implementer sends up. Wait for the
   planner's reply (Waiting for a teammate's message). The planner fixes
   each finding in the plan or disputes it. A reply that closes a bug with
   a ticket, a known gap or a reworded description is a dispute, not a
   fix. A Minor bug the planner does not fix, for any reason, is recorded
   under `for review 0` the same way: it is never a dispute and never a
   stop. Sort each Critical or Important finding the planner disputes as
   product or engineering, as in Spec. Rule an engineering one yourself,
   with a source (a URL or `file:line`): a ruling may show the finding is
   wrong, and never closes a true `introduced` or `on-path` bug with a
   ticket or a known gap (U191, U301). Record it under "Lead's rulings" in
   the state file, and send it to `planner`; it takes no U-number. A
   product dispute, or a Critical or Important finding whose fix the
   approved spec rules out (a non-goal or a lead's call, which you wrote),
   is a stop (Red-team dispute): show the finding, the planner's position
   and the options. Propose one past the highest U-number you can find
   (Jira `text ~ "Owner ruling" ORDER BY updated DESC`, newest comments
   first), and the owner confirms or corrects the number with the ruling.
   Record the answer as "Owner ruling U<n>" in a comment on the ticket, and
   send it to `planner`.
4. If this round returned no Critical other than an `unrelated` bug, leave
   the loop once step 3 has closed every Important finding other than an
   `unrelated` bug. Otherwise go to the next round.

If round 3 returned a Critical that is not an `unrelated` bug, STOP and
put it to the owner (Red-team dispute), and send the ruling to `planner`;
there is no round 4.

However the loop ends, wait for `planner` to report every fix and ruling
applied (Waiting for a teammate's message; when its last report already
covers everything sent to it, that report is in hand and no timer starts),
then shut it down (Shutting a teammate down). Comment on
the ticket: the final verdict, and the counts fixed and ruled.

## Implementation (implementer)

Choose the implementer's model before the spawn. It is `sonnet`, since it
follows a red-teamed plan and the review loop reviews the result, unless the
plan's file list (for a bundle, `<state dir>/small-fix-plan.md`) meets the
trigger of `rls-auditor`, `append-only-auditor` or `valuation-verifier`,
judged from each agent's description as Review loop step 3 judges a diff.
Then it is `opus`. Record the choice in the state file before the spawn, as
`Implementer model: <sonnet | opus>, because <the files that met a trigger |
no trigger met>`. A respawn or a resume that finds that line spawns on its
model and does not judge again.

Spawn a teammate named `implementer` (general-purpose, on the model the
`Implementer model:` line records, with `effort: "high"` on either model:
it follows a red-teamed plan, TYRE-498, U258) with:

> You implement `<plan path>` for <keys> with superpowers:executing-plans,
> inline; the spec is `<spec path>` (a small fix has none). Do not dispatch
> a subagent or run `/code-review`; a teammate cannot collect it: the
> result is lost (ADR-0023). You have a subagent tool; do not use it, and
> do not load requesting-code-review. For the skill's final review, read
> that skill's `code-reviewer.md` and do the review yourself over the range
> from `git merge-base origin/develop HEAD` to HEAD, and ledger it as
> `Final review: self-review (a teammate cannot collect a reviewer: the result is lost, ADR-0023)`.
> Work in place on branch `<branch>` in this checkout; do not create a
> worktree. For a bundle, one commit per key, each naming its key (for a Minors left
> open ticket, one per line). Business
> rules go in SQL with a test in `db/tests/`; transport and auth go in Go
> (CLAUDE.md). Run every command that finishes in the foreground, unpiped,
> with the Bash timeout up to 600000 ms, and read its real exit code. Never
> end your turn to wait on a background job: nothing wakes you when it
> finishes. Check `make api-run` readiness with a foreground `curl`. Where
> the skill says to stop and ask, send the question to the lead and wait;
> never decide it yourself. Never merge, locally or on GitHub. A bug you
> find is handled by its class (`docs/how-work-runs.md`, Which bugs a branch
> fixes, U191); send the lead anything `unrelated` with the evidence. A bug whose
> fix needs a live environment step or a decision you cannot make, or would
> take a small fix past the small-fix definition (`docs/how-work-runs.md`,
> Small fixes), goes to the lead with the
> evidence; wait for its answer. Send anything that is not a bug to the
> lead with the evidence. Before your last `make check`, do steps 1 to 3 of
> `.claude/commands/comment-audit.md` over the comments your commits add or
> change, and fix each one that breaks `docs/comments.md` yourself, in one
> commit that names the first key. Leave a comment you are unsure about as
> it is, and send it to the lead with the evidence as an item that is not
> a bug; do not wait for an answer (TYRE-485, U219). With your last message, report
> the final-review line, the number of comments the audit fixed, and the
> rulings and deferred minors the skill lists. When the skill
> reaches finishing-a-development-branch, do not present its menu: end with
> an empty `git status --porcelain`, send the lead "ready for review
> <branch>" with the `make check` exit code, then stop; do not push or open
> a PR.

Wait for its report (Waiting for a teammate's message). When the
implementer reports, write its report verbatim to
`<state dir>/implementer-report.md` before anything else: the skill deletes
its own ledger when it finishes. "Ready" with a non-zero `make check` exit,
or with anything in `git status --porcelain`, is not ready: tell it so and
wait. A bug it sends up goes into review 0's
findings file (Review loop step 3), so the verifier verifies and classes it
before Review loop step 5 acts on it. Put each finding that is not a bug
through the schedule test (`docs/how-work-runs.md`, Which bugs a branch fixes,
U130): a ticket linked to its key for one that
passes, the PR's "Set aside" list for the rest (U130). Then shut
`implementer` down (Shutting a teammate down) before the review loop, so
two writers are never in the checkout together.

In a cloud session the implementer's `make check` is its cloud set
(The gates in a cloud session).

## Review loop (you)

It runs on the local branch before the push, so the PR opens already
reviewed (`docs/how-work-runs.md`, The review loop, U192, U212). A round's `<id>` is
`1`, `2`, `3`, `gate`, `ci`, `minor` or `owner-<n>`, and review 0's is `0`. Its files in
`<state dir>`, one per dispatch, are an input file (`fix-<id>-input.md`
for a numbered round; `owner-fix-<n>.md`, `gate-fix.md`, `ci-fix.md` or `minor-fix.md`
for a round outside the two), `fixer-<id>-report.md`, a gate fixer's
`fix-<id>-gate-input.md` and `fixer-<id>-gate-report.md`, a row A retry's
`fixer-<id>-retry-report.md` or `fixer-<id>-gate-retry-report.md`,
`findings-<id>.md`, `review-<id>.md`, `code-review-<id>.json` (the review
script's stdout), `code-review-<id>.err` (its stderr), `code-review-<id>.md`
(the review's result, written only when it passed its checks), their
copies `code-review-<id>-first.json`, `-first.err` and `-first.md` (the
first attempt that returned nothing, kept before step 3 runs the script
again) and
`auditor-<id>-<agent>.md` (one auditor's raw output, `<agent>` being
`rls-auditor`, `append-only-auditor` or `valuation-verifier`). Its state
line is `Fix <id>:`.
The classes
are `docs/how-work-runs.md`'s, Which bugs a branch fixes (U191), and severity
is its Severity; the flags `rule 1-3`
and `spec` are defined in `/review-pr` step 5.

Run the gate, here and in Hand-over, as
`make pipeline-lint-log LOG=<state dir>/gate-<short sha>-<HHMMSS>-lint.log`,
then
`make pipeline-test-log LOG=<state dir>/gate-<short sha>-<HHMMSS>-test.log`,
each in the foreground, unpiped, Bash timeout 600000 ms (docs/lessons.md,
2026-10-01); never `make fmt`, which rewrites files. Each step writes its
output to its log and prints only a verdict, because the lead carries every
gate's output for the rest of the run (TYRE-498, U259). Type `<short sha>`
and `<HHMMSS>` into the make call literally, never as `$(...)`.
`<short sha>` is the first 12 characters of HEAD's full sha, the one read
with `git rev-parse HEAD` for the `Gate:` line. `<HHMMSS>` is what
`date -u +%H%M%S` prints just before the step starts, a fresh reading each
time a step runs, so a second gate of the same head, or the web-test
timeout re-run, never overwrites a log a fix input names. In a cloud session
the gate is the cloud set (The gates in a cloud session).

A step's result is its `gate log <log>: exit <code>` line, which on red
ends `, last 40 lines:` and is followed by those lines; the code recorded
is that line's. For a call with no such line in its output, take the first
case that fits:

- **No log was written**, after a refusal of the log path or a typo in the
  call: fix the call and run it again. Such a call ends in the foreground,
  so a call that moved to the background is the next case, never this
  one. For a call that ended in the foreground, tell this case from the
  last one with `rg -n '^gate log .*: exit [0-9]+$' "<log>"`, the search
  the next case uses: an error that the file cannot be found means no log
  was written, and no match means a log with no verdict line.
- **The call moved to the background**, past the Bash limit: it is still
  running. Wait to be woken by its exit, as for the review script (Review
  loop step 3), then find the verdict with
  `rg -n '^gate log .*: exit [0-9]+$' "<log>"` and take the last match as
  the step's result. You have not read its tail, so on red its fix input
  holds that line and the log's path, and the fixer reads the log.
  Never start a gate while another may still be running: both reset the one
  shared database. When the `rg` finds no verdict, the next case applies.
- **A log was written and has no verdict line**, from a call cut off in the
  foreground or one woken from the background: stop (The run cannot go
  on), naming the log. Never run the step again, since its orphaned `make`
  may still be running (docs/lessons.md, 2026-10-01).

A web-test timeout in a file the branch did not touch is re-run once
before it counts as red. On red the call has printed the log's last 40
lines. Read nothing more, unless the web-test timeout rule needs every
failing test file and those lines do not show them all: then list them
with `rg -n -F ' FAIL ' "<test log>"`, which matches the line vitest prints
for each failing test, ` FAIL  <file> > <test>`. Record every gate
you run as `Gate: <full sha>; lint exit <code>, test exit <code | n/a>; logs <lint log>[, <test log>]; <UTC time>`,
the sha from `git rev-parse HEAD`, the logs being those of the runs whose
exit codes it records, and `n/a`, with no test log, when lint was red and
the test did not run. A head is gated once: where this playbook runs the
gate, first read the `Gate:` lines; when one records lint exit 0 and test
exit 0 for HEAD's full sha and `git status --porcelain` prints nothing,
that gate stands and is not run again.

1. `base=$(git merge-base origin/develop HEAD)`; record it as
   `Review base:`. A docs-only diff `base...HEAD`, by the definition in
   `docs/how-work-runs.md`, How work runs, stage 5, skips the loop: record
   stage `loop done` and go to Hand-over. When a bug waits
   for review 0 (one the implementer sent up, or one under `for review 0`
   on the state file's Red team line), it skips only the code
   review and the auditors: step 2 records the file list, review 0's
   findings file holds those bugs alone, the verifier's prompt says `no code
   review (docs-only)` in place of the code review's count, the `Review 0:`
   line records `code review none (docs-only)`, and the loop goes on from
   the verifier (step 3) as for any review 0. Before every review and every
   fixer, check that `git branch --show-current` prints the run's branch.
2. **The range.** `<from>` is `base` for review 0 and the round's `before`
   for a re-review. Record `git diff --name-only <from>...HEAD` as the
   range's file list; an empty list means there is nothing to review and is
   an error, not a clean review.
3. **Review `<k>`.** Start the code review as a background Bash call, in
   exactly the form the allow rule in `.claude/settings.json` matches, with
   no `cd`, variable or wrapper in front:
   `bash scripts/pipeline-review.sh <state dir> <k> <from>`. It runs
   `/code-review high` in its own Opus process with `<from>...<HEAD sha>` as
   its target, since with no target the review can read a wider diff
   (ADR-0023, amended 10 and 17 Nov 2026). Dispatch each of `rls-auditor`,
   `append-only-auditor` and `valuation-verifier` whose trigger the range's
   file list meets, each unnamed and each given the range and that file
   list. The auditors return long before the script, so save each one's raw
   output on arrival to `<state dir>/auditor-<k>-<agent>.md`. Wait to be
   woken when the script exits. Gate on its exit code and its last line,
   never on a file existing. A review is exit 0, a last line `REVIEW: ok`
   and, when that line ends `findings 0`, a reply that reviewed. At
   `findings 0`, and only once the line passes, read
   `<state dir>/code-review-<k>.md` yourself before anything else below,
   because the script passes an empty array whatever the prose around it
   says (TYRE-477). An empty array is a clean review unless that prose asks
   a question, says the review could not or did not run, or stops short (it
   ends mid-sentence or names files it did not read). Anything that is not
   a review is a finder that returned nothing, so run the script once more.
   A review id gets one such rerun, whichever way it returned nothing.
   Before the rerun, copy each of `code-review-<k>.json`, `.err` and `.md`
   that exists to `code-review-<k>-first.json`, `-first.err` and
   `-first.md`, since the rerun deletes or overwrites all three. A second
   finder that returned nothing for the same id stops for the owner (The run
   cannot go on) with both `REVIEW:` lines and the `-first` files. Once the
   reply is a review,
   build `<state dir>/findings-<k>.md`: copy the result with
   `cp "<state dir>/code-review-<k>.md" "<state dir>/findings-<k>.md"`, so
   the verifier reads the review's findings byte for byte, then append each
   `auditor-<k>-<agent>.md`, and for review 0 each bug the implementer sent
   up and each bug the red team sent to review 0 (Red team step 3). Then
   dispatch one fresh unnamed general-purpose subagent, the
   verifier, with `model: "opus"`:

   > You verify review findings for <keys>; you fix nothing. Follow
   > `.claude/commands/review-pr.md` steps 1, 4 and 5 in their verifier
   > form. Spec: `<spec path>`; plan: `<plan path>` (a bundle has only
   > `<state dir>/small-fix-plan.md`). `Review base: <base sha>`. Range:
   > `<from>...<HEAD sha>`; its files: <file list>. Raw findings:
   > `<state dir>/findings-<k>.md`. The code review's own count is <n,
   > from its `REVIEW: ok` line>; at 0 the lead has read its whole reply
   > as a clean review (Review loop step 3), so say that after the report's
   > first line. Previous report: <the path of the latest `review-<j>.md`
   > written before review <k>, or none when no earlier `review-<j>.md`
   > exists>; with one, step 1's
   > Sources in force stand in for the tickets and the SRS.
   > Owner answers so far: <from the state file>. Give every raw item a
   > severity by `docs/how-work-runs.md`, Severity, before anything else. Give
   > the full pass of steps 4 and 5, the disproof against the code and the
   > spec and the full report entry, to every item that could be Critical or
   > Important, every item against rules 1 to 3 and every spec finding. Every
   > other item is a Minor and gets one line: its ID, `file:line`, what is
   > wrong in a clause, and its `Class:` line, read from the diff against the
   > review base without reproducing it. An `unrelated` Minor's line also
   > carries `ticket: <key>` or `ticket: none found`, with the search used.
   > Account for every raw item: kept with its severity and class, dropped
   > with a one-clause reason, or set aside with why; step 5's limit of five
   > Minors does not apply to you. Write the report to
   > `<state dir>/review-<k>.md`; if the write fails, reply with the whole
   > report. End your reply with one line:
   > `VERDICT: <merge | merge after fixes | do not merge>`.

   `Review base` is the merge base, which decides `introduced`; it is not
   the range's start. Serialise anything that resets or loads the
   database, since every agent here shares one local database. Step 3
   writes no `Review <k>:` line: a resume reads that line as a finished
   review (Before anything, step 5), so it is written only in step 4, after
   the verifier.
4. **Read `review-<k>.md` yourself.** You decide on its text, never on a
   count the verifier reports; take the counts from its class words. Leave
   out its `## Sources in force` section, which holds no finding and is
   carried for the next verifier (TYRE-498, U259):
   `rg -n --crlf '^## ' "<state dir>/review-<k>.md"` lists the report's
   headings with their line numbers (`--crlf`, since a report can end its
   lines in CRLF). Read every line except those from the
   `## Sources in force` line up to the next heading's line, so everything
   after the section, the `Scope:` line included, is read. Read the report
   whole when it has no `## Sources in force` heading, more than one, or no
   heading after it. Every
   item in `findings-<k>.md`, whatever its severity and whoever gave it
   (`/code-review`, an auditor, the implementer or the red team), must
   appear in the report as kept with its severity and class, as dropped with a reason,
   or as set aside with a reason: `/code-review` gives no severity, so the
   verifier assigns it by `docs/how-work-runs.md`, Severity. Count the raw items against the report's entries;
   if one is missing, dispatch the verifier again once. A verified finding that arrives from outside the range is classified like any other and does not widen the next review.
   Record the `Review <k>:` line, with the code review's model keys and
   finding count from the `REVIEW: ok` line, or, if that line has left your
   context, from `<state dir>/code-review-<k>.json` (its `modelUsage` keys)
   and `<state dir>/code-review-<k>.md` (the length of its fenced array),
   and, for a numbered review, stage `review <k>`.
   In the same edit, record a `Design audit candidates:` line for each
   mechanism the report recommends `/design-audit` for, from its Design
   audit candidates list and from any recommendation elsewhere in the
   report that the list missed. A run holds one line per mechanism: a
   recommendation on a mechanism already recorded replaces that line,
   keeping the finding IDs, files and report paths of both, and in
   `fixed <n> times (<where>)` every round or PR either line names, each
   counted once. Two recommendations name the same mechanism when the
   report says the later one repeats or stands on the earlier, or when the
   later finding sits in code the earlier candidate's fix changed; the
   wording does not decide it. When you cannot tell, keep both lines, since
   a duplicate costs the owner less than two mechanisms joined. A later
   round that fixes a line's finding never removes the line
   (`docs/how-work-runs.md`, Design audit candidates). Recording a
   candidate is not an action of step 5 and changes nothing step 6 judges.
5. **Act on the classes**, recording each action in the state file as it
   happens. A verified rule 1 to 3 finding, whatever its class or severity, is a stop, once per finding: show the owner the evidence and the proposed fix before anything else is done with it. One the owner has ruled on is not a stop again.
   Then, for each finding not waiting on the owner: an `unrelated` bug that had the
   verifier's full pass gets its evidence as a comment on the ticket the
   report names, or, when the report found none, one ticket linked to the key
   it came up under; record it under `Unrelated:`. An `unrelated` Minor's one
   line goes as a comment, marked unverified, on the ticket its line names;
   with `ticket: none found` it gets a `Set aside:` line and no ticket is
   raised. A `not a bug` finding without the `spec`
   flag takes the schedule test (U130): a ticket linked to its key for one
   that passes, a "Set aside" line for the PR body for the rest. If the
   owner has an `unrelated` one fixed here: write
   `<state dir>/owner-fix-<n>.md` holding that finding copied from the
   report and re-marked `on-path (owner, <UTC time>)`, record
   `Fix owner-<n>: before=<HEAD>; started`, and run it as a round outside
   the two (below).
6. **Judge** what is open across this loop's reports, input files and
   fixer reports, not only the last report. A finding a round's input file
   gave its fixers and that no commit of the round fixes is still open, with
   two exceptions for a Minor. One its fixer reported `not reproduced` is
   closed: record it under `Set aside:`. One its fixer reported
   `not fixed, <why>` is closed for the run: record it under
   `Minors left open:`. A Minor on a `Minors left open:` line never enters a
   later input file. An owner answer closes a finding only as the meaning of
   open in `docs/how-work-runs.md`, Which bugs a branch fixes, allows: one
   that orders or shapes a fix does not. Then take the first case that fits.
   A Minor never starts a round (U212).
   - **A blocking finding is open** (`docs/how-work-runs.md`, A blocking
     finding): after review 0 it is fix round 1, and after round 1 has
     closed, fix round 2. After round 2 or round 3 has closed, by any row of
     Close a round, it is the cap (step 9, U196).
   - **An `introduced` or `on-path` Minor is open and the state file has no
     `Fix minor:` line:** run The Minor batch (below).
   - **Otherwise:** record stage `loop done` and leave the loop.
7. **Fix round `<k>`** (1, 2, or 3 when the owner chooses it at the cap):
   record `Fix <k>: before=<HEAD>; started`. Write
   `<state dir>/fix-<k>-input.md` holding every blocking finding step 6
   holds open and every open `introduced` or `on-path` Minor beside them that
   is not on a `Minors left open:` line, each copied with its `Class:` line
   and severity and, under it, each owner answer recorded for it, verbatim
   with its time. Dispatch a fresh unnamed
   general-purpose subagent with `model: "opus"` and the fixer brief
   below, that file being its `<input path>` and
   `<state dir>/fixer-<k>-report.md` its `<reply path>`. Then Close a
   round `<k>`.
8. **Re-review `<k>`** over `<before>...<after>` as in steps 2 to 5, when
   Close a round sends it here; then step 6.
9. **The cap:** run `/design-audit <mechanism>` (report only) on the open
   blocking findings, passing this loop's review report paths, then STOP (The
   cap). Show what is open and the audit report path. The options: one more
   fix round (round 3 after round 2; the next `owner-<n>` round after a round
   outside the two, its `owner-fix-<n>.md` holding the open findings as
   step 7's input file does; after round 3, the same options minus this one),
   a different design, or end the run (`docs/how-work-runs.md`, The review
   loop, U212). A different design or end the run is End the run. A different
   design is not built in this run; the ticket goes back through its spec.

**End the run**, for a large ticket or a bundle: comment the stop or the
owner's choice, what is open and any audit report path on each key, record
`ended at the cap`, and leave the branch. If a PR is open, comment the same
on it and name it to the owner. For a bundle, tell the owner the other keys
can be relaunched as a new job once this run's state directory is deleted,
or moved out of `.superpowers/sdd/`, and its branch deleted, or renamed to
a name without the key.

**A round outside the two** (`owner-<n>`, `gate`, `ci`, `minor`): record its
`Fix <id>: before=<HEAD>; started` line if it is not there yet, dispatch
one fresh fixer as in step 7, that round's input file being its
`<input path>` and `<state dir>/fixer-<id>-report.md` its `<reply path>`,
then Close a round `<id>`. Its judge (step 6) reads only its own input file, fixer
reports and re-review, step 6's three cases do not apply to it, and for
`minor` The Minor batch's net is its judge. A blocking finding open: the cap
(step 9). An `introduced` or `on-path` Minor open: once the loop has ended (the
state file has a `Fix minor:` line, or its stage is `loop done` or later),
record it under `Minors left open:` and do not fix it; before that, it stays
open for the next round or the Minor batch. Nothing blocking open: go on from
the step that started the round. An `owner-<n>` round started while the stage
is `minor fix` goes on by the `Fix minor:` line: if it ends `net done` (the
round came from the batch's cap), record stage `loop done` and go to Hand-over;
if not (the round came from step 5 in the batch's re-review), go on to The
Minor batch's net. Once the PR is open, add the round's Decisions lines,
report paths and any new `Minors left open:` lines to `pr-body.md`. Add each
`Design audit candidates:` line its re-review recorded there too, replacing
the body's line for a mechanism the new line joined, give each body line a
cap audit covered the `; audited` paths Hand-over step 2 gives it, and, when
the round adds a line and Hand-over step 2 deleted that heading, restore it.
Then run
`gh pr edit <n> --body-file <state dir>/pr-body.md`.

**The Minor batch** (`docs/how-work-runs.md`, The Minor batch, U212), once per
run. Record `Fix minor: before=<HEAD>; started`. Write
`<state dir>/minor-fix.md` holding every open `introduced` or `on-path` Minor
not on a `Minors left open:` line, each copied as step 7 copies a finding. Run
it as a round outside the two. Its re-review is Re-review `minor` (step 8).
Then its net, in place of step 6, in this order, recording each line once:

1. each `introduced` or `on-path` Minor its re-review found, each Minor its
   fixer reported `not fixed, <why>`, and each Minor in `minor-fix.md` that no
   commit fixed and its fixer did not report `not reproduced`: a
   `Minors left open:` line, closed for the run;
2. each Minor its fixer reported `not reproduced`: a `Set aside:` line;
3. an `unrelated` bug or a finding that is not a bug: step 5 has already taken
   it;
4. append `; net done` to the `Fix minor:` line;
5. a blocking finding its re-review found, or one still open in the batch's own
   files: the cap (step 9). Otherwise record stage `loop done` and go to
   Hand-over.

### Close a round `<id>`

Every round runs this once its fixer replies, and a resume runs it on an
open `Fix <id>:` line. Each dispatch's `<reply path>` is its own report
file: `<state dir>/fixer-<id>-report.md` for the first fixer,
`<state dir>/fixer-<id>-gate-report.md` for a gate fixer (row F), and for
a row A retry of either `<state dir>/fixer-<id>-retry-report.md` or
`<state dir>/fixer-<id>-gate-retry-report.md`. The fixer writes that file
and replies with only its path and its `STATUS:` line, since a lead that
saves each reply types every report out again and carries it in its
context (TYRE-498, U259). Read the file with the Read tool. When a reply
holds the whole report, as the brief asks when the fixer's write fails,
and the file is missing or does not end with the reply's `STATUS:` line,
write the reply to that path yourself, over a retry's `dispatched` line
too, as for the verifier (When something fails), and only then judge the
round. Otherwise write nothing: the file is the report.
The reply judged is the latest dispatch's: the gate fixer's when
`fix-<id>-gate-input.md` exists, else the first fixer's, and its retry's
when that retry file exists. There is no reply when the fixer returned
none, when its reply has no `STATUS:` line, or when its report file is
missing or does not end with the reply's `STATUS:` line; a retry file that
holds only its `dispatched` line is still no reply. On a resume there is
no reply in hand: the judged dispatch's report file is its reply when its
last line is a `STATUS:` line, and there is no reply when that file is
missing or ends any other way. Take the first row that matches; each ends
in one action.

| Row | The lead finds                                                                                                                              | Next                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A   | No reply, no `STATUS:` line, or `STATUS: stopped` for a reason rows B and C do not name                                                     | If the judged reply is already a retry's, stop (The run cannot go on). Otherwise write that fixer's retry file holding `dispatched <UTC time>`, which records the retry, dispatch it again with the same `<input path>`, `git log <before>..HEAD` and the retry file as its `<reply path>`, which the retry fixer writes over, and close the round again.                                                                              |
| B   | `STATUS: stopped`: a blocking finding's fix would break the small-fix definition                                                            | Stop (Not a small fix). Once the owner is told, End the run, whatever answer is recorded.                                                                                                                                                                                                                                                                                                                                              |
| C   | `STATUS: stopped`: a blocking finding's fix would contradict the spec, or needs a live environment step or a decision the fixer cannot make | Stop (Live step or decision) on that finding, unless an answer for it is already recorded. Record the answer under the finding's ID. An answer that orders or shapes a fix keeps the finding open, so the next input file carries it with the answer (step 7); one that leaves the finding as it is closes it (step 6). Then go on from row D.                                                                                         |
| D   | `git status --porcelain` prints anything                                                                                                    | Stop (The run cannot go on) for the owner's keep-or-discard call. The owner commits or discards the edits; once the tree is clean, close the round again from row D.                                                                                                                                                                                                                                                                   |
| E   | `git rev-list <before>..HEAD` prints nothing                                                                                                | Close with `after=<before>`, re-review `none`, and go to step 6. An empty range has nothing to re-review (U196).                                                                                                                                                                                                                                                                                                                       |
| F   | The gate (Review loop, above, which says when a recorded one stands), run now, is red                                                       | In round 1, 2, 3, `owner-<n>` or `minor` with no `fix-<id>-gate-input.md` yet: write it, holding each failing command (`make lint`, or `VITEST_MAX_WORKERS=4 make test`), its exit code, its log's path and the lines the step printed, or its verdict line alone when the verdict came from the log, as one finding marked `on-path (red gate, <UTC time>)`, and a line telling the fixer to read the log itself; dispatch one fresh fixer with it as its `<input path>`, `<state dir>/fixer-<id>-gate-report.md` as its `<reply path>` and `git log <before>..HEAD`, and close the round again. Otherwise it is a second red (a `gate` or `ci` round's first red is its second): stop (Red gate), and do what the owner answers. |
| G   | The gate is green                                                                                                                           | Close with `after=<HEAD>` and both exit codes, and go to Re-review `<id>` (step 8).                                                                                                                                                                                                                                                                                                                                                    |

Closing (rows E and G) fills the same fields on every `Fix <id>:` line:
`after`, the lint and test exit codes (`n/a` in row E), the fixer report
paths and the re-review path or `none`; and the stage: `fix <k>` for a
numbered round, `minor fix` for `minor`, `gate fix` for `gate`, and for `ci` stage `CI fix` after
its push (Hand-over step 4). Every fixer, in every round, a row A retry and
a row F gate fixer included, is dispatched with `model: "opus"` and gets the
brief below; a fixer dispatched again (row A) or a gate fixer (row F) also gets
`git log <before>..HEAD` as the commits this round already holds. The
round keeps its recorded `before` throughout, so every fixer commit stays
inside its re-review range.

### The fixer brief

Give each fixer this brief verbatim, its placeholders filled:

> You fix review findings for <keys> on branch `<branch>`, in place, in this checkout. The job is <a large ticket, spec `<spec path>` | a small-fix bundle>. The findings file is `<input path>`; read it yourself, it is the brief. Fix every finding it marks `introduced` or `on-path`, and every Critical or Important finding it flags `spec`. A finding marked `unrelated`, or `not a bug` and not flagged `spec`, is not yours. An owner answer under a finding is the owner's ruling on it: follow it. For each: write a regression test that fails first, then the fix. Then search the lines this branch adds or changes (`git diff $(git merge-base origin/develop HEAD)...HEAD`) for the same mistake elsewhere, and fix every instance there in the same commit, each with a test that fails first where a test can reach one. The search covers only those lines (U191, U301). A Minor reaches you unverified. Report it `not reproduced`, with what you tried, only when you cannot show it is true: for code, the test that should fail does not; for a comment, doc or playbook line, the line is true when you read it against the code or file it describes. A false line you fix, and your report says no test can fail first for a prose line. Then probe your fix on inputs the findings file does not list, the NULL or empty case included, and say which you tried. One commit per finding, naming its key. Never amend, rebase or revert a commit you did not author. Do not dispatch subagents. Do not push. Business rules go in SQL with a test in `db/tests/`; transport and auth go in Go (CLAUDE.md). Run `make fmt`, then the tests your fixes touch and every command the findings file names as failing, each in the foreground, unpiped, with the Bash timeout up to 600000 ms, and read each exit code; tests that reset the local database are expected. The lead runs the full gate after you. If the formatter changed files, commit them, and end with an empty `git status --porcelain`. For a blocking finding (Critical or Important, or flagged `rule 1-3` or `spec`): if the job is a small-fix bundle and its fix would break the small-fix definition (`docs/how-work-runs.md`, Small fixes), or its fix would contradict the spec, or needs a live environment step or a decision you cannot make, stop and report that instead of fixing. For a Minor, those reasons are reported `not fixed, <why>` and you go on with the rest, still `STATUS: done`. Write your whole report to `<reply path>` (if it exists, read it first, then write over it): each finding with its commit, its test and the instances its search found (each with `file:line`, or none found and the search it ran), or `not reproduced` with what you tried, or `not fixed, <why>`; the probes you ran; each command you ran with its exit code; and one Decisions line per fix for the PR body. End the file with one line: `STATUS: done` or `STATUS: stopped, <why>`. Then reply with only `<reply path>` and that same last line. If the write fails, reply with the whole report instead, ending with that line.

## The gates in a cloud session

In a cloud session `make check`, `make lint` and `make test` take their cloud
path by themselves: they run the gates that need no Docker and print one
`SKIPPED in a cloud session` line for each one they leave to CI (`make help`,
TYRE-497). The PR's CI is then the full gate, and the work is not ready for
the merge until CI is green on the pushed head; CI there is the first run of
the gates the lead's gate skipped, and a red is handled as the Review loop
already says. When the gate ran in a cloud session, the PR body's "How it
ran" lists its skip lines, read with
`rg -n '^SKIPPED in a cloud session' <lint log> <test log>`. Launching a run
in a cloud session is TYRE-499. This section changes no step, no brief and no
command.

## Hand-over (you)

1. Run the gate (Review loop) yourself on every run, loop or no loop, unless a
   `Gate:` line already stands for HEAD (Review loop, above).
   Non-zero: a gate fix (round `gate`, stage `gate fix`). Write
   `<state dir>/gate-fix.md` with each failing command (`make lint`, or
   `VITEST_MAX_WORKERS=4 make test`), its exit code, its log's path and the
   lines the step printed, or its verdict line alone when the verdict came
   from the log, each as one finding marked
   `on-path (red gate, <UTC time>)`, and a line telling the fixer to read
   the log itself. Run it as a round outside the two (Review loop), that
   file being its input file.
2. Write `<state dir>/pr-body.md` from `.github/pull_request_template.md`:
   one `Closes` line per key; "How it ran" with the spec path, or each
   key's small-fix plan with the reason for its call, the red-team verdict
   and counts, the lead's calls and rulings, and the review line ticked
   with the report paths and "rounds: <n>"; Decisions with the fixers'
   Decisions lines, a `Minor batch: <before>..<after>` line when one ran, and
   each `unrelated` bug with its ticket; Minors left open with each
   `Minors left open:` line, one per line with `file:line`; Design audit
   candidates with each `Design audit candidates:` line, one per line
   without its label, the heading deleted when there are none; "Set aside"
   with the deferred minors, each `Set aside:` line and the findings from
   the schedule test that are not bugs. An `introduced` or `on-path` bug
   never goes there (U191), except a Minor closed as not reproduced (U212),
   and a design audit candidate never does.
   A candidate whose mechanism a cap audit of this run covered, by the
   same-mechanism test in Review loop step 4, ends with
   `; audited <path>[, <path>...]`, the report path of every cap of the run
   that covered its mechanism, in the order the caps ran, each read from
   that cap's `Owner answers:` line after `audit`. Only for a cap answer
   recorded without its path, the path is the newest
   `.superpowers/sdd/*-design-audit*/report.md` that cites this run's
   `<state dir>`, comparing file times read with `date -u -r <file>`.
   Then list the branch's commits with
   `git log --oneline <Review base>..HEAD` and check each against the
   body. A commit that no key's own work, small-fix plan or Decisions line
   covers gets a Decisions line, because a summary written from what the
   lead remembers leaves small changes out (TYRE-484).
3. `git push -u origin <branch>`. Run `gh pr list --head <branch> --json number`
   and use an existing PR; otherwise
   `gh pr create --base develop --head <branch> --title "<type>(<scope>): <every key in full> <summary>" --body-file <state dir>/pr-body.md`.
   Record the PR number at once, and stage `PR opened`.
4. Wait for CI on the pushed head the way close-out waits
   (`.claude/commands/close-out.md`, step 2), never with
   `gh pr checks --watch` (docs/lessons.md, 2026-09-16). After a cloud
   session's gate, this wait is the first run of the gates it skipped
   (The gates in a cloud session). Record the push's
   UTC time under `Waits:` as `push <sha>`. The 60 minute clock below runs
   from it, or from a later `rerun` record for this head, or, on a resume
   with neither recorded for this head, from the resume; read it with
   `date -u` before each wait. Find the run:
   `gh run list -R Rourke9001/TyrePlatform --branch <branch> --commit <full head sha> --workflow CI --json databaseId,status,conclusion,url`.
   If it is not listed yet, run `make pipeline-wait S=30` and list again.
   Still not listed 60 minutes after the push: stop (The run cannot go
   on). Watch in the foreground, unpiped, Bash timeout 600000 ms:
   `timeout 540 gh run watch <id> -R Rourke9001/TyrePlatform --interval 30 > /dev/null 2>&1`,
   then read
   `gh api repos/Rourke9001/TyrePlatform/actions/runs/<id> --jq '.status, .conclusion, .run_attempt, .run_started_at'`,
   and repeat until `completed`. Past 60 minutes and still not
   `completed`: cancel it (`gh run cancel <id> -R Rourke9001/TyrePlatform`),
   record `cancel <id>`, and watch it at most twice. Still not `completed`
   after the second watch: stop (The run cannot go on). A run you
   cancelled is judged by the conclusion it ends with, like any other, so
   one that finished `success` before the cancel took is green. Sixty
   minutes is close-out's bound for the same wait, and three times the
   longest job timeout in `ci.yml`. Then read plain `gh pr checks <n>`
   once and require every row to be terminal.
   The run is red when it is `completed` with any conclusion but
   `success`. Read the attempt's jobs:
   `gh api repos/Rourke9001/TyrePlatform/actions/runs/<id>/attempts/<run_attempt>/jobs --jq '.jobs[] | [.name, .status, .conclusion, .started_at] | @tsv'`.
   A job is red when its conclusion is anything but `success` or
   `skipped`. A job that ended `cancelled` or `timed_out` touches no file
   in the diff, whatever the diff holds, and so does a red run with no red
   job when the run itself ended `cancelled` or `timed_out`. For a red
   run, take the first case that fits:
   - **The head the `ci` round pushed:** stop (Red gate), with no re-run,
     whatever its jobs ended (`docs/how-work-runs.md`, The review loop: a second
     red stops for the owner).
   - **The one re-run is spent:** a `rerun` is recorded under `Waits:` for
     this head, and the run's `run_attempt` is above 1. Stop (Red gate).
     A recorded `rerun` with `run_attempt` still 1 did not happen, and is
     not spent.
   - **No red job's failure touches a file in the diff, and the run has a
     red job or itself ended `cancelled` or `timed_out`:** re-run it once.
     Run `gh run rerun <id> --failed -R Rourke9001/TyrePlatform`, and once
     it returns, record `rerun <id>` with the UTC time. Then check that it
     took, reading the run and its new attempt's jobs up to three times,
     each after `make pipeline-wait S=30`: `run_attempt` has risen, and in
     the new attempt each job that was red is not `completed`, or has a
     `started_at` later than the new attempt's `run_started_at`. Compare
     GitHub's times with each other, never with `date -u`. Every attempt
     lists every job, with the old result carried over for a job that did
     not run again, so a job being listed proves nothing. Taken: wait as
     above. Not taken by the third read: wait as above until the run is
     `completed`, run `gh run rerun <id> -R Rourke9001/TyrePlatform`, which
     re-runs every job, and check it the same way. Not taken either: stop
     (The run cannot go on).
   - **Any other red run** is the CI fix (round `ci`): save the failing
     job's log with
     `gh run view <id> -R Rourke9001/TyrePlatform --log-failed > <state dir>/ci-<id>.log 2>&1`,
     write `<state dir>/ci-fix.md` naming that path as one finding marked
     `on-path (red CI, <UTC time>)`, run it as a round outside the two
     (Review loop), push, record stage `CI fix` after that push, and wait
     again.

   Record `CI <result> @ <head sha>` on the `PR:` line.
5. Move every key to In Review, comment the PR link on each, set stage
   `handed over`, and tell the owner, written as Owner stops says:
   the PR, the rounds, what was fixed, the tickets touched, and the lead's
   calls. Say that the code review is done, since the review loop ran on
   the branch before the PR opened, and that no further review is owed.
   Name no further review for the owner to run: the owner read an
   optional one as a review still owed (TYRE-485, U219). List each step
   the owner still owes after the merge, or say there is none: a step
   that a ticket's definition of done, the spec or an owner answer leaves
   until after the merge, such as a check on staging; the SRS row in each
   `docs/HANDOFF_srs_errata_<key>_<date>.md` this run wrote, for the
   owner's Cowork agent to paste (Spec). The owner merges, and close-out runs by itself from the
   merge. Say how many design audit candidates the PR body lists and that
   close-out comments them on the standing ticket after the merge; they are
   not a step the owner owes. Say that close-out lists anything else it
   finds under Waiting on the owner (TYRE-485, U220). A finding from a review the owner runs
   anyway is fixed outside the run, as on the manual path
   (`/ticket` step 12). Until
   that PR merges or closes, a new `make pipeline` for another job stops,
   because a late fix round works in this checkout.

## When something fails

- A teammate goes idle without the report its stage needs: Waiting for a
  teammate's message says when to ask it once and when it has failed. It
  reads the stage's output first (git log, the executing-plans ledger under
  `.superpowers/sdd/`), since a reply can arrive late.
- A teammate errors, stops early, or has failed by Waiting for a teammate's
  message: shut it down (Shutting a teammate down), so two never work in
  this checkout at once, then spawn a new one from the state file once, at
  the effort its spawn line names, on the model that line names or, for the
  implementer, the model its `Implementer model:` line records. End its spawn prompt with: "A gate the
  teammate before you started may still be running, so run a failing
  baseline once more before you stop and ask." If that fails too, stop and
  tell the owner.
- A finder, verifier or fixer that returns nothing, or whose hand-back
  does not end with its terminal line (`VERDICT:` for the verifier,
  `STATUS:` for a fixer, whose hand-back is both its reply and its report
  file's last line, by Close a round, and exit 0 with a last line
  `REVIEW: ok` for the review script, whose reply at `findings 0` must
  also have reviewed, by
  Review loop step 3), is dispatched again once, on the same model, then
  the owner. Gate
  on that line, never on a file existing (docs/lessons.md, 2026-09-03 and
  2026-11-09). A verifier whose line is there but whose `review-<k>.md` is
  missing: write its hand-back to that path yourself before going on.
- These stop for the owner under the row "The run cannot go on": an
  empty file list (Review loop step 2); `git branch --show-current` not
  printing the run's branch; a verifier that still misses a raw finding
  after its second dispatch (step 4); a dirty tree after a fixer
  (Close a round, row D); a finder (the review script included), verifier
  or fixer that returns nothing twice (above, and row A); a red team whose
  second dispatch also returns nothing, is declined or gives no verdict
  (Red team step 1); a gate step that wrote its log and has no verdict
  line, named by its log (Review loop, the paragraph on the gate); a
  snapshot that printed no `plan=` line twice (Waiting for a teammate's
  message, step 1). Shutting a
  teammate down adds three: a teammate still listed after `TaskStop`, a
  failed teammate's checkout that has not settled in six reads, and an
  implementer whose HEAD moved or tree went dirty while it shut down. Hand-over
  step 4 adds three: no CI run listed for the pushed head 60 minutes after
  the push, a run you cancelled at 60 minutes still not `completed` after
  two watches, and a whole-run re-run that did not take. A second red gate is the row "Red gate"
  (row F), and a round outside the two, the Minor batch included, that leaves a
  blocking finding open is "The cap".
- A usage limit: stop. The state file holds the run;
  `make pipeline T="$ARGUMENTS"` resumes it.
- Judge a stage by its output on disk, in git and on GitHub, never by a
  task's status, which can lag. The team listing is read only where the two
  Teammates subsections say, and always beside what is on disk.

## State file template

```
# Pipeline state: <keys>
- Keys:
- Last finished stage: none | triage | spec | plan | red team | implementation | review 0 | fix 1 | review 1 | fix 2 | review 2 | fix 3 | review 3 | minor fix | loop done | gate fix | PR opened | CI fix | handed over | ended at the cap
- Branch:
- Small fix: <key>: yes/no, because (one line per key)
- Spec: <path> @ <commit>
- Lead's calls: <question>: <choice> (<source>)
- Plan: <path>
- Red team: round <r>[ second dispatch]: <verdict>, C<n> I<n> M<n>; fixed <n>, ruled <n> (U<n>, ...); lead's rulings: <finding>: <ruling> (<source>); for review 0: <finding> (<class>, <evidence>)
- Implementer model: <sonnet | opus>, because <the files that met a trigger | no trigger met>
- Implementer report: <state dir>/implementer-report.md; make check exit <code>
- Review base: <sha>
- Review <k>: <from>...<to>; code review <model keys>, <n> findings; introduced <n>, on-path <n>, spec <n>, unrelated <n>, not a bug <n>; rule 1-3 <n>; scope <m> outside; report <path>
- Unrelated: <finding>: <ticket>, commented | raised
- Fix <id>: before=<sha>; started | after=<sha>; lint exit <code | n/a>, test exit <code | n/a>; reports <path>[, <retry path>][, <gate report path>][, <gate retry path>]; re-review <path | none>[; net done]
- Gate: <full sha>; lint exit <code>, test exit <code | n/a>; logs <lint log>[, <test log>]; <UTC time>
- Minors left open: <finding ID>, <file:line>, <what is wrong>
- Design audit candidates: <mechanism>; files: <paths>; findings: <IDs>; fixed <n> times (<where>); report <paths>
- Set aside: <finding ID>: <reason>
- PR: #<n>; CI <result> @ <head sha>
- Waits:
  - <UTC time>: <teammate | CI>: <baseline <snapshot line> | timer <task id> | wake: <running | idle | absent>, <moved <fields> | quiet <n> in a row>[, asked]; <snapshot line> | shutdown request | absent before the request | gone at read <n> | TaskStop | settled at read <n> | push <sha> | rerun <run id> | cancel <run id>>
- Owner answers:
  - <UTC time>: <stop>[, <finding ID>][, audit <path>]: <answer verbatim>
```

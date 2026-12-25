# ADR-0023: The lead runs the review and fix loop inside the run

- **Status:** Accepted (owner, 9 Nov 2026, with U191 to U195). Its PR is
  #208. It supersedes ADR-0018's stage 5
  decision and its push stop. Amended 10 Nov 2026 (TYRE-476, U205), 14 Nov 2026 (TYRE-481, U212), 16 Nov 2026 (TYRE-484, U215), 17 Nov 2026 (TYRE-485, U219, U221; TYRE-488, U222), 5 Dec 2026 (TYRE-498, U258), 10 Dec 2026 (TYRE-498, U289) and 25 Dec 2026 (TYRE-513, U338, U339).
- **Date:** 2026-11-09
- **Deciders:** Rourke (owner)
- **Related:** ADR-0018 · TYRE-470, TYRE-395, TYRE-476, TYRE-484, TYRE-485, TYRE-488, TYRE-498 · U123, U124, U125, U146,
  U191 to U195, U205, U215, U219, U221, U222, U258, U289 · spec `docs/superpowers/specs/2026-11-09-autonomous-runs-design.md`

## Context

ADR-0018 kept stage 5 outside the agent team, in a session the owner
starts, because a teammate could not collect what `/review-pr` dispatches.
PRs #166 and #167 show what that costs. Both were bundles of small fixes run
by hand through `/ticket`. Each took about eight stage 5 rounds over a week,
and the owner carried every report from the review session to a fix
session.

The spec names two causes:

- Stage 5 sits outside any run, so the owner is the messenger.
- Every round re-reviewed the whole branch, and U146 said to fix every bug
  found, whatever file and however old. The loop had no reason to end.

The constraints on any design:

- Nothing that wrote the code reviews it. That is U125's reason, and it
  stands.
- Every agent is Claude. The owner runs no second vendor and no second
  subscription.
- The owner merges every PR (U123) and is asked only where the owner's
  answer is needed.
- Agent teams are still experimental, so a Claude Code release can change
  what a run can collect (ADR-0018).

Two spikes on 9 Nov 2026, on Claude Code 2.1.319, tested what a run can
collect:

- **The teammate spike.** One dispatch, not retried. The teammate's Agent
  call returned "The subagent ended without delivering a report through
  SubagentHandback, so no report was delivered", and the lead received
  nothing. On 2.1.296 ADR-0018 saw a teammate's subagent result rerouted to
  the lead; on 2.1.319 it was dropped. A teammate still cannot collect its
  subagents' results.
- **The lead spike.** All three checks passed. Three unnamed
  general-purpose subagents each committed, and each report reached the
  lead. An unnamed `rls-auditor` reply reached the lead. With the branch's
  upstream set to a scratch base at the first spike commit,
  `/code-review high` with no target ran as a background fork and returned
  nine findings to the lead. Every file they cited was in
  `git diff --name-only <base>...HEAD`, none cited the base commit's file,
  and a planted unguarded `rm -rf` was the top finding. A committing
  subagent also ran `/verify` before its commit, which reset the local
  database. The source for these two details is TYRE-470, comment of
  9 Nov 2026 on the red team and the spikes, since the plan is gitignored.

The lead spike's review check has a limit. The base commit held nothing to
flag, so the check shows the review stayed inside the range's files. Had
the review read a wider diff, nothing in that commit would have drawn a
finding, so the check could not have caught a superset diff. The installed
binary also accepts an `<a>...<b>` argument, which the spike did not test.

## Options considered

### Option A: keep stage 5 outside the run, and add only the cap and the scope rule

A separate session runs `/review-pr` as today, with U191's bug classes, a
re-review of each fix's commits only and a cap on rounds.

Why it is attractive: the smallest change, and the reviewer stays a whole
separate session. **Its downside:** the owner still carries every report
between two sessions, which is one of the two causes, and the run still
ends at an unreviewed PR.

### Option B: the lead collects the reviews and dispatches the fixers

The lead dispatches the finders as fresh contexts and collects their
results, then verifies and classifies each finding. Each round, it
dispatches a fresh fixer as its own subagent. The lead never edits code, so
it can collect a review without breaking U125's reason.

Why it is attractive: no owner relay, and the PR opens already reviewed.
The lead spike showed the lead collecting a committing subagent, an auditor
and a `/code-review` fork on 2.1.319. **Its downside:** the reviewer runs
inside the author's run and on the author's vendor, and the whole loop
rests on one spike on one version of an experimental feature.

### Option C: the reviewer and the fixer as teammates

Each would be a full, separate Claude instance, as the planner and the
implementer are, watched from the agent panel.

Why it is attractive: the same shape as the rest of the team. **Its
downside:** a reviewer teammate runs `/code-review`, which dispatches a
background fork, and a teammate cannot collect what it dispatches.
ADR-0018's spike on 2.1.296 saw a teammate's fork report to the lead, and
the teammate spike saw a teammate's subagent result dropped on 2.1.319.
Rejected on the teammate spike.

### Option D: a second vendor as the reviewer

A model from another vendor reviews the branch the run built.

Why it is attractive: a reviewer from another vendor does not share the
author's model, so it does not share its blind spots. **Its downside:** a
second account and a second subscription. Rejected because the owner runs
Claude only.

## Decision

We will run the code review and its fix loop inside the `make pipeline`
run, before the push, with the lead dispatching and collecting the finders
and a fresh fixer each round (Option B).

- The finders are fresh contexts: `/code-review` and the auditors the diff
  triggers. The lead collects their results, as it collects the red team's.
- A fixer is the lead's own subagent, new each round, briefed with the
  round's report path. The implementer teammate has shut down before the
  loop starts, so one writer is in the checkout at a time.
- No teammate dispatches a review or a fixer. A teammate cannot collect its
  subagents' results (the teammate spike) or a `/code-review` fork
  (ADR-0018's spike). The lead can collect a review. The lead spike showed
  a `/code-review` fork returning to it, and since the lead writes no code,
  U125's reason holds.
  *(Amended 2026-11-10 by TYRE-476. The review now runs as its own process;
  see the amendment below.)*
- A review reads the range set through the branch's upstream. The upstream
  form is the `/code-review` skill's documented default and the one the
  lead spike ran. The lead checks the upstream ref before each review and
  the files the findings cite after it, because the spike's check could not
  have caught a superset diff, and a review of the wrong diff would end the
  loop falsely.
  *(Amended 2026-11-17 by TYRE-485, U221. A re-review that read the whole
  PR still cited files in its range (docs/lessons.md, 2026-11-17), so the
  lead reads which diff the review ran in its transcript instead, by
  `pipeline.md`, Review loop step 4.)*
  *(Amended 2026-11-17 by TYRE-488, U222. The review gets the range as its
  target; see the amendment below.)*

The owner's rulings of 9 Nov 2026 set the loop's rules. Each lives in
CLAUDE.md, not here:

- U191, the bug classes, replacing U146's scope (Which bugs a branch
  fixes).
- U192, the review inside the run and its cap, amending U125 (How work
  runs, stage 5, and The review loop).
- U193, the push that opens the PR is not an owner stop, replacing U124
  (The stops).
- U194, an SRS change is recorded on the working ticket with no new ticket,
  amending the 29 Sep 2026 ruling (the SRS paragraph at the top).
- U195, the lead drafts the spec, and a job is one large ticket or a bundle
  of small fixes (How work runs).

The lead's steps are in `.claude/commands/pipeline.md`. `/ticket` stays the
manual path and keeps a separate-session `/review-pr`, since no lead
collects a review there.

## Consequences

**Good:**

- One launch takes a job to a reviewed PR, and no report passes through the
  owner.
- The loop ends. It makes at most three review passes before the cap, where
  #166 and #167 took about eight, and the two later passes read a fix's
  commits, not the whole branch.
- The push is not a stop, so the owner is asked only where an answer is
  needed.

**Bad:**

- A same-vendor reviewer is weaker than a cross-vendor one. The implementer
  runs on Sonnet and the finders and the fixer on the session's top model,
  so the reviewer is on a different tier from the author. That offsets part
  of the gap, not all of it.
  *(Amended 2026-11-10 by TYRE-476. Each step's model is in the amendment
  below.)*
- An `unrelated` bug is deferred to a ticket, which is what U146 was
  written to stop. It holds only if the ticket that owns the code really
  gets the evidence.
- Two fix rounds can stop a run that a third would have closed.
- The loop depends on the lead's subagents returning, which only the lead
  spike proves, on one version. A Claude Code release can break it, and
  `/ticket` with a separate-session `/review-pr` is the fallback.
- A fixer that commits can run `/verify` and reset the local database, as a
  spike subagent did.
- A run cannot take one key out of a bundle or reopen after hand-over; both
  were cut on 9 Nov 2026, so at the cap the run ends and the owner relaunches
  the other keys, and a late finding is fixed on the manual path.
- TYRE-395, a CI step that fails a code PR with no ticked review line, was
  closed unbuilt into TYRE-470. The review line in the PR template is still
  a written rule that nothing checks.

**Revisit when:** a teammate can collect its own subagents; or the first
three runs under this loop hit the cap.

**Amended 2026-11-10 (TYRE-476, U205):** each step of a `make pipeline` run
has a model the owner chose, set in a file in the repo. Before this, every
agent with no model in its dispatch or its agent file took the lead's model
unless the caller's shell set `CLAUDE_CODE_SUBAGENT_MODEL`, and a
`/code-review` fork cannot leave the lead's model, so a lead on Fable
reviewed on Fable, and fixed on Fable too unless the shell set that
variable.

| Step | Model | Where it is set |
| --- | --- | --- |
| Lead: triage, spec, orchestration | Opus, effort high (U289) | `scripts/pipeline.sh` |
| Spec builder check | Opus, effort high (U258) | `.claude/commands/pipeline.md`, its dispatch; the effort from `scripts/pipeline.sh` |
| Planner teammate | Opus, effort xhigh (U258) | `pipeline.md`, its spawn line |
| Red team of the plan | Opus, effort xhigh, for both dispatches (U219, U258) | `.claude/agents/plan-red-team.md` frontmatter |
| Implementer teammate | Sonnet, or Opus when the plan's files meet an auditor's trigger; effort high on either (U258) | `pipeline.md`, Implementation |
| Code review | Opus | `scripts/pipeline-review.sh` |
| Auditors | Opus, effort xhigh (U258) | their frontmatter |
| Verifier | Opus, effort high (U258) | `pipeline.md`, its dispatch; the effort from `scripts/pipeline.sh` |
| Fixers, every round | Opus, effort high (U258) | `pipeline.md`, each fixer dispatch; the effort from `scripts/pipeline.sh` |
| Anything the playbook does not name | Opus, effort high (U258) | `CLAUDE_CODE_SUBAGENT_MODEL` and `CLAUDE_CODE_SUBAGENT_EFFORT`, exported by `scripts/pipeline.sh` |
| Close-out routine | Sonnet | the cloud routine, set by the owner |

U205's reasons: Fable where the text is short and the decision is big, Opus
where much code is read or a mistake costs a fix round, Sonnet for
implementing a checked plan, and Haiku only for file searches. The lead
writes the spec and orchestrates, and never implements or reviews code.

The Decision's `/code-review` fork is replaced, because a fork runs on the
lead's model. The lead runs `scripts/pipeline-review.sh`, which starts
`/code-review high` in a separate `claude -p --model opus` process in the
checkout, with the range still set through the branch's upstream. Two spikes
on Claude Code 2.1.322 proved the `claude -p` process the script starts
(TYRE-476, comment 14181 and the one after it): a planted one-file range, and
the merged TYRE-471 branch of 32 files. Each exited 0 in under six minutes,
used Opus alone, was denied no tool, and cited only files in its range. The
script counts a review only when the process exits 0 inside its time bound,
the JSON result is a success with no permission denial, `modelUsage` holds an
Opus key and nothing but Haiku beside it, and `result` holds a fenced JSON
array of findings. The block is the reply's only fenced block, and any other
line that starts with a fence marker fails the review. Claude Code does not
document that shape. A release
that changes it fails the check and stops the run for the owner, and is never
read as a clean review.

The Bad bullet on tiers changes in one case. The implementer runs on Sonnet
by default and every finder and fixer on Opus, so the reviewer is on a
different tier from the author. When the plan's files meet an auditor's
trigger, the implementer runs on Opus and the reviewer is on the author's
tier. The auditors those files trigger are then the independent check for
that work.

**Amended 2026-11-14 (TYRE-481, U212):** the loop's rules live in `docs/how-work-runs.md`, which took CLAUDE.md's process sections, so the line above that says each lives in CLAUDE.md now reads that file, under the same section names. U212 amends U191, U192 and U198. Only a blocking finding (a Critical or Important `introduced` or `on-path` bug, a rule 1 to 3 finding or a spec finding) starts a fix round or reaches the cap. A Minor rides in a round that runs anyway, or in one Minor batch after the loop, whose re-review fixes nothing and lists its Minors in the PR for close-out to file. Accepting a Minor at the cap goes. The verifier gives the full pass only to an item that could block, and the lead gates each head once.

**Amended 2026-11-16 (TYRE-484, U215):** the red team's agent file pins its
effort at high, since on Fable the effort level sets how much the model
thinks and how many tool calls it makes, and the line outranks the level of
the session that starts the agent (https://code.claude.com/docs/en/sub-agents,
Frontmatter reference). A red team dispatch that returns nothing, is
declined or gives no verdict is dispatched again once on Opus: Fable's
safety classifiers can decline a request, and Anthropic's guide says to
retry a declined request on another model
(https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2,
Calibrate effort and Safeguard refusals). A model passed on the dispatch
outranks the agent file's (the sub-agents page, Choose a model).

**Amended 2026-11-17 (TYRE-485, U219):** two changes to what a run spends,
from the TYRE-472 run's token usage summed from its session transcripts
(the figures are in the ticket). The red team runs on Opus at effort high,
which amends U205: its two rounds on Fable were about a sixth of the run.
Its second dispatch after a failure stays on Opus, which amends U215, so the change of model
in the 16 Nov amendment goes. And `scripts/pipeline.sh` exports
`CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1`, so no agent of a run calls the
advisor the settings name: at least 16 calls, each sending a whole
transcript uncached to Fable, were about a quarter of the run, and every
agent of a run already has a checker after it. The variable is proved for
the review's own process (TYRE-476); for the lead, a teammate and a
subagent it is checked on the next run's transcripts. The lead stays on
Fable: cache reads cost the same on both models, so Opus there would save
about a twentieth of the run.

**Amended 2026-11-17 (TYRE-488, U222):** a review gets its range as
`/code-review`'s target, `<from>...<head>` with both ends as full shas, and
the branch's upstream no longer carries it. The upstream reached the review
only as a line in its prompt, and on Claude Code 2.1.326 every manual
re-review read the whole PR. U221 added a check that read the review's
transcript afterwards, at the cost of a rerun and an owner stop under
`/pipeline` and a by-hand hunk read under `/review-pr`. `/code-review`
documents a Git revision range as a target
(https://code.claude.com/docs/en/code-review-local.md, Choose what to
review). A spike on 17 Nov 2026 ran four Opus reviews of merged ranges under
`claude -p`: with no target and the upstream at the round's start, the
review read the whole PR, and with the range as its target, three of three
read only the range, in about half the time and cost. The target is still
text the model reads, not a limit Claude Code enforces, so three runs do not
prove it holds every time. A review that reads a wider diff costs items to
dispose of, and it can leave a bug in the range unreported. When more
findings survive than its limit, `/code-review` keeps only the most severe
across everything it read, so a bug in the range can be cut. On the same
commits, the spike's whole-PR control put seven of its eight items on the
PR's earlier commits, where the run that named the range put all nine on
the round's two files. The spike saw none read a narrower diff. On the
spike's result, U222 drops the transcript check with its rerun and its
stop, and the upstream ref, its assertions and the push rule go with it.
This amends U221; TYRE-488 holds the spike's figures.

**Amended 2026-12-05 (TYRE-498, U258):** a run sets every agent's effort,
where before it set only the lead's and the red team's. The TYRE-240 run,
summed per agent from its transcripts (TYRE-498), ran every other Opus agent
at xhigh, the level the owner's user settings save for Opus: 1,667 of its
2,200 calls and about two thirds of its list-price cost. The red team, the
planner and the three auditors now run at xhigh, since a gap in a plan or a
missed rule 1 to 3 finding costs a fix round or worse. The implementer,
fixers, verifier, builder check and any agent the playbook does not name run
at high, since each works from a checked plan or a report and has a checker
after it. The red team's line amends U215 and U219. The agent files pin
their level. `scripts/pipeline.sh` exports `CLAUDE_CODE_SUBAGENT_EFFORT=high`
for a subagent whose dispatch and file name none. A spike on Claude Code
2.1.337 (5 Dec 2026) proved both: with the variable set, an Opus subagent with
no level ran at high, and one whose file names xhigh ran at xhigh. The two
teammates get theirs from the Agent tool's `effort` on the spawn. The
sub-agents page documents that parameter for subagents only
(https://code.claude.com/docs/en/sub-agents.md, Choose an effort level). The
in-process teammate code of 2.1.337 applies it, and the next run's
`make pipeline-usage` effort column is the check.

**Amended 2026-12-10 (TYRE-498, U289):** the lead runs on Opus at effort
high, which amends U205 and replaces the 17 Nov amendment's reason for
keeping it on Fable. That reason was list price. The owner's limit is the
weekly usage bar, and Fable has a bar of its own. The two runs with readings
on both sides moved the Fable bar 17 and 18 points, so it held five or six
runs a week. Across the 11 runs from 5 to 10 Dec the lead was the only Fable
agent, and $35 of the average $113 a run. At Opus prices the same
tokens are about $23. Anthropic's own measurement of Fable 5.2 as an
orchestrator in Opus 5.5's place is 19% more cost for about the same score,
on one benchmark
(https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence,
Orchestrator strategy). The owner put Fable there before the playbook had
proved itself, and now trusts an Opus lead to follow it. The risk is a weaker
spec, and the builder check, the red team and the owner's approval still
follow it. The next run is measured with both bars read before and after. The
red team stays on Opus at xhigh: at high, none of the 10 runs from 17 to 25
Nov had a Critical in its plan, and at xhigh 6 of the 10 red-teamed runs from
5 to 10 Dec did.

**Amended 2026-12-25 (TYRE-513, U338, U339):** with the agent team gone, every step is a subagent the lead starts and collects, so no step is left that a teammate could lose. CI on the last commit pushed is the gate, and the lead runs no gate of its own. The last pass of Minor fixes is reviewed again only when it changed something on the "always large" list of `docs/how-work-runs.md` (U338). The review's child gets its own narrow allow list, because a cloud session does not trust its checkout, and `--include-pre-existing`, so an older bug on the branch's path is reported. The table of 10 Nov now reads:

| Step | Model | Where it is set |
| --- | --- | --- |
| Lead | Opus, effort high | `scripts/pipeline.sh`; in a cloud session, the session's own |
| Spec builder check | Opus, effort high | `.claude/commands/pipeline.md`, Spec |
| Planner | Opus, effort xhigh | `pipeline.md`, its table of agents |
| Red team of the plan | Opus, effort xhigh | `.claude/agents/plan-red-team.md` |
| Implementer | Sonnet, or Opus when its files meet an auditor's trigger; effort high | `pipeline.md`, Build |
| Code review | Opus | `scripts/pipeline-review.sh` |
| Auditors | Opus, effort xhigh | their agent files |
| Verifier | Opus, effort high | `.claude/agents/verifier.md` |
| Fixer | Opus, effort high | `.claude/agents/fixer.md` |
| Anything else | Opus, effort high | `scripts/pipeline.sh`; in a cloud session, the lead names both |
| Close-out routine | Sonnet | the cloud routine, set by the owner |

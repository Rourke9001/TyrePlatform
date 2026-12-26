# ADR-0018: One run takes each ticket to its PR; a routine runs close-out

- **Status:** Accepted
- **Date:** 2026-10-12

## Decision

One Claude Code session, the lead, takes a job from triage to a reviewed pull request. On the
desktop `make pipeline` starts it. In a cloud session the owner types `/pipeline`. Both follow
`.claude/commands/pipeline.md`.

The lead starts each helper as a plain subagent, one at a time, and is woken when it ends.
ADR-0023 covers the review inside the run. `/ticket` is the same work by hand.

After the merge, a cloud routine runs close-out. It lives in the owner's claude.ai account, not
in this repo. To build it again: it runs on Sonnet, in this repository, with the Atlassian
connector only. It fires on a pull request closed and merged into `develop` whose title names a
`TYRE-` key, which needs the Claude GitHub App on the repository. Its prompt says to check out
`origin/develop`, then follow `.claude/commands/close-out.md` with `<number> cloud`. Everything
else belongs in that file, where a change to it is reviewed. `docs/runbooks/github-access.md`,
step 4, says how to set and test the trigger.

## Why

- Run by hand, one ticket was three or more chats, and each handoff waited for the owner to
  notice it.
- Jira stays the only record of the work. A tool with its own tasks would be a second one.
- A plain subagent's result comes back to the lead. In an agent team, what a teammate's own
  helpers found was lost or went to the lead instead, and a lead could wait on a teammate that
  nothing would wake. Anthropic's advice for work done in order is subagents.

## What this rules out

- **A second tracker.** Paperclip lost because its own issue is what starts an agent. GitHub
  Issues is not used, for the same reason.
- **Claude Code's Workflow tool for a whole job.** A running workflow cannot stop to ask the
  owner.
- **An agent team.** `scripts/pipeline.sh` clears the switch for one, because while it is on
  every subagent that is given a name starts as a teammate.

**Look at this again when** the first runs on subagents find more serious bugs after the first
review than the median of the last ten runs on a team.

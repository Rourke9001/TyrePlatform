# ADR-0023: The lead runs the review and fix loop inside the run

- **Status:** Accepted
- **Date:** 2026-11-09

## Decision

The run that builds a change also has it reviewed and fixed. The lead pushes the
branch, starts the reviewers, collects what they find and hands it to a fixer. The lead writes
no code and no fix. `docs/how-work-runs.md` holds the rules of the loop, and
`.claude/commands/pipeline.md` the steps.

The code review runs as its own process, `scripts/pipeline-review.sh`, and gets the commits to
read as its target, both ends as full hashes.

Each agent has a set model and effort. The table in `.claude/commands/pipeline.md`, the agent
files and `scripts/pipeline.sh` hold them.

## Why

- **Inside the run.** With the review in a separate chat, the owner carried every report
  between two sessions, and two bundles of small fixes took about eight rounds each.
- **The loop ends.** A later review reads only the round's own commits, and only a finding that
  blocks, or red CI, starts a round.
- **The lead may collect a review** because it wrote none of the code. Nothing that wrote the
  code reviews it.
- **Its own process.** A review started inside the lead's session runs on the lead's model. The
  script sets Opus and passes a review only if it exited cleanly, ran on Opus, was
  refused no tool and returned a list of findings. The shape of that reply is not documented, so
  a Claude Code release may change it. The script then fails, and never reads as a clean review.
  It has its own list of allowed tools because a cloud session does not trust its checkout, so
  the project's list is ignored there, and one refused tool fails the review.
- **The range as the target.** Left to work the range out from the branch, a review of one fix
  round read the whole pull request.
- **`--max-findings default`** is spelled out because a review otherwise reuses the last limit
  the owner typed in any session.
- **`--include-pre-existing`** is there because a review otherwise leaves out older bugs, and one
  on the branch's path is fixed on the branch.
- **Models.** Opus reads much code, or works where a mistake costs a fix round. Sonnet builds
  from a checked plan, and moves up to Opus when the files meet an auditor's trigger. Fable does
  not lead: it has its own weekly limit, which held five or six runs.
- **Effort.** Extra high for the planner, the red team and the auditors, where a miss costs a fix
  round or worse. At high, the red team found no Critical in ten runs. At extra high it did in
  six of ten. High for the rest, since each has a checker after it. Without a set level, agents
  took the owner's own, and that was most of a run's cost.
- **No advisor model.** Its calls were about a quarter of a measured run, and every agent already
  has a checker after it.

## What this rules out

- A reviewer from another vendor. It would not share the author's blind spots, but the owner runs
  Claude only. Building on Sonnet and reviewing on Opus makes up part of that. Where Opus builds,
  the auditors are the separate check.
- `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` and `CLAUDE_CODE_EFFORT_LEVEL`. Each outranks the setting of
  every single agent, so `scripts/pipeline.sh` clears both.

## Coming change

Claude Code's documentation says `--bare` will become the default for `claude -p`. Bare mode
does not load `CLAUDE.md` or use the subscription sign-in, and the review needs both.
When that release comes, `scripts/pipeline-review.sh` has to turn bare mode off.

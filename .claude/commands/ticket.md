---
description: Work a ticket by hand, from reading it to a reviewed pull request
argument-hint: <TYRE-123> [more keys for related small fixes]
---
Work **$ARGUMENTS** by `docs/how-work-runs.md`. Only the owner starts `make pipeline`,
which does the same with one subagent at a time.

1. **Read** the ticket and its comments (`listJiraIssueComments`, because `getJiraIssue`
   only counts them). Search the SRS for each requirement, its ID as a quoted phrase. Say
   who uses this, where it starts today, what changes, what must not, and how we will know
   it works. Give the size and why, and every open "Before it starts" item of the job's row in
   `docs/implementation-order.md`. An item with no answer stops its ticket. Otherwise go on.

2. **Branch.** If a pipeline is working in this checkout, stop and say so. Do the same if
   `git status --porcelain` prints anything, unless this ticket's own branch is checked out.
   If that branch exists, an earlier session was lost: read its log, its pull request and CI,
   the ticket and the report folder, finish or remove its uncommitted files, and go on from
   the first step with no result. Otherwise move the ticket to In Progress, and run
   `git fetch origin` and
   `git checkout --no-track -b TYRE-123-short-description origin/develop`.

3. **Spec** with its **trial**, if it is large.

4. **Plan**, unless it is small: `superpowers:writing-plans`.

5. **Red team**, if it is large: the `plan-red-team` agent, with the spec path, the plan
   path and the key, and in a second round the first one's findings and your changes. Keep for
   step 9 every bug the plan does not fix, and every finding you think is wrong.

6. **Build**, with `superpowers:subagent-driven-development` when the plan has three or
   more tasks. If the plan starts with a shared part, stop after it and do steps 8 and 9 on those
   commits, with `<run>/part` for `<run>`. Then build the rest, and run `/comment-audit`.

7. **Pull request.** On the branch, delete this job's row from
   `docs/implementation-order.md` and correct any other line there that names its keys.
   Push, and open a draft from `.github/pull_request_template.md`:
   `gh pr create --draft --title "feat(capture): TYRE-123 what changed" --body-file <file>`.
   Write `Closes` for a ticket this finishes and `Refs` for one with work left. In a cloud
   session, read `.claude/commands/pipeline.md`, In a cloud session: `gh pr` is refused there, and
   the pull request opens after step 9.

8. **Visual check.** Keep this job's reports in `.superpowers/sdd/<date>-<key>/` of the main checkout,
   called `<run>` here. Run `make visual-needed`. If its last line says `needed`, give a fresh
   `visual-checker` agent the key, the spec, the approved design, `<run>`, the merge base and an id:
   that of the review that follows, `0`, `1`, `2` or `minor`. After each fix round run
   `make visual-gate RUN=<run>`, and check again if it refuses. After a round of words alone, a
   verifier grades what it finds.

9. **Review.** You wrote the code, so you do not judge it. Do steps 2 to 4 of
   `.claude/commands/review-pr.md` in this checkout, without the worktree, and change
   nothing while they run. `<run>` is the report folder. Add the bugs from step 5 and the visual
   report to the raw findings. Tell the verifier when this is the first review of the ticket or of
   its shared part. Save its report as `<run>/review-<id>.md`. After review 0 run
   `make brake-check RUN=<run>`, and send back a report that it cannot read. Then follow the review
   loop. Each round's review starts from the commit before the round. Record the last pass under
   Decisions as `Minor batch: <before>..<after>`.

10. **Hand over** when the spec is deleted, `make visual-gate RUN=<run>` passes and CI is
    green on the last commit pushed.
   - Raise a ticket for each `unrelated` Critical or Important bug that has none open. A parked
     one (`post-poc`) does not count. List `unrelated` Minors under Bugs left open.
   - Check every commit against the pull request's text. Add each mechanism that has drawn
     two fixes under Design audit candidates, with its files and those commits.
   - If there was a visual check, make its private page as `.claude/commands/pipeline.md`, Hand
     over 3, says.
   - Mark it ready, or on the PC ask the owner to press **Ready for review**. Move the tickets to In Review and link it on each.
   - Tell the owner what changed, what you decided, the page, and each step owed after the merge.

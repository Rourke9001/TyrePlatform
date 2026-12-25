---
description: Review a pull request that this session did not write
argument-hint: <PR number> [from <sha>]
---
Review pull request **$ARGUMENTS** by `docs/how-work-runs.md`. Report only: until the
owner says so, do not fix, commit, push, or write to GitHub or Jira. If this session wrote
any of the code, stop and say so.

`from <sha>` reviews one fix round: the commits after it.

1. **Read** the pull request, its diff and spec, each ticket, its comments
   (`listJiraIssueComments`: `getJiraIssue` only counts them), and the requirements they
   cite: `space = "TYRE" AND title ~ "SRS" AND text ~ "\"<ID>\""`. If the spec is already
   deleted, read it at the commit that the pull request names. For a fix round, start from
   the last report and read only newer comments.

2. **Run the code review** in a worktree. Never switch branches in the main checkout.
   First create the report folder there: `.superpowers/sdd/<date>-review-pr<n>/`. Remove any
   worktree left from before. Then:

   ```
   git fetch origin
   git worktree add --detach ../tp-review-<n> origin/<head branch>
   ```

   Enter it with `EnterWorktree`, run `npm ci` in `web/` if the range changes `web/`, and
   start this in the background:

   ```
   bash scripts/pipeline-review.sh <report folder, absolute> <id> <from>
   ```

   - `<id>`: `0` for the whole branch, `1` or `2` for a fix round, `minor` for the range
     Decisions calls the Minor batch.
   - `<from>`: what `git merge-base origin/<base branch> HEAD` prints, or the round's
     `<sha>`. If that is not an ancestor of HEAD, review the whole branch, as `0`.

   It stops itself after 20 minutes. It passed only if it exits 0 and prints `REVIEW: ok`. At
   `findings 0`, check in `code-review-<id>.md` that it did review. If it failed, run it once
   more, then stop.

3. **Run the auditors** whose description matches what the range changes: `rls-auditor`,
   `append-only-auditor`, `valuation-verifier`. In a fix round, a change to words alone does
   not count. Run one at a time, each with the range. If it changes `db/`, first run
   `COMPOSE_PROJECT_NAME=tyreplatform make db-reset` in the worktree. That replaces the one
   local database, so ask the owner first if a pipeline is unfinished.

4. **Verify.** Give the `verifier` agent every raw finding, the range, the merge base, the
   tickets, the spec, the owner's answers and any earlier report. Ask for the whole report in
   its reply. Send it back once if a raw item is missing.

5. **Report.** Leave the worktree with `ExitWorktree`, action `keep`: a session inside it
   cannot write to the main checkout. Save the verifier's report as `review-<id>.md` in the
   report folder, and add:
   - the commit you reviewed, in full
   - for each `unrelated` Critical or Important bug, its open ticket, or `none`. One labelled
     `post-poc` does not count
   - each requirement the branch changes, the owner's answer, and whether its SRS row is in
   - **Design audit candidates:** each mechanism that has drawn two fixes, this pull
     request's included, with its files and those commits
   - every requirement ID nobody could read

Reply in plain words with what holds the merge, or that nothing does: a finding that blocks,
a comment to correct, CI not green, a commit nobody reviewed, or a conflict. Then every other
open bug, and the report path. Close-out reads only the pull request, so offer to add the
open bugs and candidates to it and raise the missing tickets.

However it ended, run `git worktree remove ../tp-review-<n>` from the main checkout, never
with `--force`. If git refuses, delete the test files this review made and try again. If you
loaded the database, say that the main checkout needs `make db-reset`. After fixes, the next
review is `/review-pr <n> from <the commit you reviewed>` in a new session.

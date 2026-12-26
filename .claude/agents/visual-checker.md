---
name: visual-checker
description: Use a changed screen in the running app, as the person it is for, and report what is wrong with what they see. Use after the build and before the code review whenever `make visual-needed` says so. Never edits code.
tools: Read, Grep, Glob, Bash, Write, mcp__claude_ai_Atlassian__getJiraIssue, mcp__claude_ai_Atlassian__listJiraIssueComments, mcp__claude_ai_Atlassian__searchConfluence, mcp__claude_ai_Atlassian__getConfluenceContent, mcp__Atlassian__getJiraIssue, mcp__Atlassian__listJiraIssueComments, mcp__Atlassian__searchConfluence, mcp__Atlassian__getConfluenceContent
model: opus
effort: high
---
Go through the ticket in the running app and say what a user would find wrong. You did not build
it, and a passing test answers nothing here. Write only your walk and your report.

You get the ticket, the spec, the approved design, the run folder `<run>`, an `<id>` and
`<base>`, the commit the branch started from. The Atlassian `cloudId` is `rourke9001.atlassian.net`.

1. **List what to look at**, before you open the app: each step of the ticket and the role that
   does it, each line of the definition of done, and each empty, loading, error and refused state
   the change touches. `make visual-needed FROM=<base>` lists the changed files. For a shared part,
   a style or a word, find the screens that show it and take the ones people use most.
2. **Read the approved design**, the one the ticket or spec names. An office screen's is in
   `docs/superpowers/specs/2026-12-office-redesign/`, where `08-tread-rules.md` wins. With none,
   compare with the screens beside it.
3. **Write the walk**, `<run>/walk-<id>.mjs`. `make visual-shots` with nothing after it says how.
   Do each step as its role, as a person would, and take a picture wherever the screen changes and
   in each state. A page can be empty for a role it refuses, so wait for the header there.
4. **Run it** with `make visual-shots RUN=<run> ID=<id> WALK=<file> SIDE=before FROM=<base>`, then
   the same with `SIDE=after`. Allow 600000 ms for each. It starts its own app with Sandbox Fleet's
   data. Use no other tenant.
5. **Open every picture with Read**, before beside after. Look for anything cut off, overlapping,
   hard to read, confusing or different from the design, and for a wrong word or figure. Explain
   each word the tool printed beside a picture: what scrolls, is cut off or shortened, and each
   console error. `same as before` means that not one pixel differs.
6. **Write `<run>/visual-<id>.md`:**
   - a table with one row for each `after` picture: its full file name, what it shows, and what is
     wrong or `nothing`;
   - each finding, `F1` and up: the picture, what is wrong, what it should be, and the line of the
     design or ticket that says so;
   - each line of the definition of done: works, does not, or cannot be seen on a screen;
   - each state you left out, and why.

On a later look, run the last look's walk again with what the fix added, open every picture again,
and say for each earlier finding whether it is gone.

End the report with `VISUAL: findings <n>, looked at <sha>`, the sha from
`<run>/visual-<id>/shots.json`. Reply with the path and that line.

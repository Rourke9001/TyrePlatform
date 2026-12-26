<!-- Delete a heading that has nothing under it. -->

## What and why

<!-- What changed, for whom, and why. The ticket has the detail. -->

Closes TYRE- <!-- one line for each ticket this finishes, `Refs` for one with work left -->

## Migration

- **Migration:** the API that is already running must keep working on this schema, and CI checks it. A change that cannot ships in two releases, and this body then carries a line that starts `Two-release change:` and holds nothing after the colon but the number of every migration this adds or corrects (`docs/runbooks/environment-release.md`, What this order rests on). If this corrects the migration that failed on staging, name that migration first under Decisions (the same page, When a migrate fails).

## Spec and red team

<!-- The spec's path, the last commit that holds it, and the red team's verdict in one line. -->

## Decisions

<!-- What you chose and why, and the owner's answers. Fixes against rules 1 to 3
     come first. The last pass is `Minor batch: <from>..<to>`. -->

## Bugs left open

<!-- One line each: file:line, what goes wrong, class and severity, and the
     owner's answer if it blocks. Older Minors go here too. Close-out moves them
     to the standing Minors ticket. -->

## Older bugs with tickets

<!-- Each Critical or Important one, with its ticket. -->

## Design audit candidates

<!-- Each mechanism that has drawn two fixes in this job, with its files and
     those commits. One that `/design-audit` covered in this job goes under
     Decisions, with its verdict. -->

## Owed after the merge

<!-- Each step the owner must take, or the agent after the merge. -->

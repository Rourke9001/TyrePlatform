---
description: Judgment pass over the branch's comments before closing it out
---
Audit the comments this branch adds or changes against `docs/comments.md`.
The checker has already refused what a pattern can find. Your job is what no
script can tell: an excuse from a reason.

1. Read `docs/comments.md` in full first.
2. List every comment the branch touched:
   `node scripts/check-comment-style.mjs --since origin/develop --list`.
   Untouched comments are out of scope; this is not a licence to re-audit the
   whole repo.
3. Read `git diff origin/develop...HEAD` for comments the branch deleted. A
   deleted comment that gave a reason the code does not show comes back, in
   one plain sentence or in the name of a test.
4. Ask one question of each touched comment: **what change to the code would
   make this comment unnecessary?** If there is one, make that change: remove
   the odd code, make the mistake impossible, make a check refuse it, or
   rename. Otherwise the comment must say one of the things the standard lists,
   for a reader who has never seen the SRS, a ticket or this repo's history.
5. Report each finding as `file:line`, the comment, and the code change or
   rewrite. If everything passes, say so plainly. A finding is not a bug and
   gets no severity.
6. Only edit comments the user asks you to fix. A finding you are unsure
   about is a question for the user, not a silent pass and not a silent edit.
   Under `make pipeline` the implementer runs steps 1 to 4 on its own branch
   and fixes what it finds, so the fixes are in the PR the review loop reads.
   It leaves a comment it is unsure about as it is and sends it to the lead
   as an item that is not a bug, which the lead puts through the schedule
   test (`/pipeline`, Implementation).

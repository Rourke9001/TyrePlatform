---
description: Judge every comment this branch touched against docs/comments.md
---
Read `docs/comments.md`. Then run
`node scripts/check-comment-style.mjs --since origin/develop --list`, which prints
every comment this branch added or changed.

For each one, open the code around it. If the code proves the comment false, delete it.
Otherwise ask, in this order:

1. If it were gone, would a careful reader make a mistake? If not, delete it.
2. What change to the code, a type, a constraint, a check or a test would make it
   unnecessary? If there is one, make it, then delete the comment.
3. Does it make sense to someone who has never seen the SRS, a ticket or this
   repo's history? If not, rewrite it in plain words.

Then read every comment the branch deleted, in the diff. If one gave a reason that
neither the code nor a test's name now shows, put the reason back in one plain sentence.
Leave old comments alone on code the branch did not change.

On your own branch, make the changes and run the tests again. On someone else's,
report each as `file:line`, what is wrong, and the code change that would remove
the need for it. Never answer an excuse with a better sentence.

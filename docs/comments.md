# Comments

**Write the code so that it needs no comment.** Most code here should have none.

## When one is right

Keep a comment only when it says one of these things, and the code cannot:

- **Something outside this repo behaves in a way we cannot change, or sets a limit
  we must fit.** A browser, Postgres, Azure, a library. If a number comes from such a
  limit, name the limit.
- **A promise to a caller.** What a public route, a wire field or an SQL function
  guarantees that its name and types do not show. A few words beside a column are
  enough: `-- NULL for a spare`.
- **A fact about tyres or fleets that would make a careful reader "fix" correct
  code.** Only where no better name, type or test can carry it.
- **Something a reader would remove or reorder, and no test would fail.** A lock
  order two files share, a fence for the query planner. Name the effect. Write the
  test instead if you can.
- **A weakness the owner accepted.** What it is, what limits it, and the ADR that
  records the owner's answer.
- **A licence, or an instruction to a tool.**

Write it for a reader who has never seen the SRS, a ticket or this repo's
history. One or two plain sentences. Forty words is the limit, and most need
fewer than twenty.

```go
// Container Apps sends SIGTERM when it scales in, so in-flight requests drain here.
```

```sql
-- A numeric(12,2) local rounds on assignment; a parameter's typmod does not.
```

## When the code is what needs to change

If you are about to defend, excuse or warn, stop. The comment has found a fault
in the code. "Deliberately", "on purpose", "for now", "must not", "cannot" and
"keep in step with" are the usual signs. Do the first of these that works:

1. **Remove the odd code.** Look for the simple way first.
2. **Make the mistake impossible.** A type, a constraint, one shared function, a
   file one side reads from the other.
3. **Make a check refuse it.** Lint, or a test whose name states the rule.
4. **Rename.** A comment that explains a name is a better name.

Rewording the comment so that the checker passes is not on the list. If none of
the four can be done on this branch, say so in the pull request. Do not leave
the excuse in the file.

## Where the rest goes

| What you want to write | Where it goes |
| --- | --- |
| The requirement this meets | The name of the test that proves it: `FR-FIT-016 refuses a tyre already fitted`. Find it with `rg "FR-FIT-016" db/tests api web` |
| Why we chose this design over another | An ADR, if the choice is hard to undo. Otherwise the pull request |
| What was tried, measured or found in review | The pull request |
| What the code used to do | Nowhere. Git has it |
| Work left to do | A ticket. `TODO TYRE-123: ...`, for a ticket that is open, is the one comment that carries an ID |

An ID in a comment sends the reader somewhere they cannot go, so new comments
carry none: no SRS ID, ticket, owner ruling, spec decision or review number. A
quoted code that the program itself uses, such as `'FR-EXC-020'`, is data and is
fine. So is an ADR, because it is a file here.

## Old comments

Many comments here predate this standard. They are not examples to follow.

- **Change a comment and it is yours.** The checker judges the whole of it.
- **Change the code a comment explains, and the comment is yours too.** Leave the
  others in the file alone.
- **Never drop a reason quietly.** Delete an old comment if it is false, or if the code
  beside it says the same. If it gives a reason that the code does not show, keep the
  reason in one plain sentence, or in the name of a test. Losing the IDs is fine.
- **A merged migration never changes, and its comments are not a model.** When a
  new migration restates a function, bring the code and leave the comments
  behind. Keep one only if it passes this page.

## What is checked

`scripts/check-comment-style.mjs` runs on each edit, in `make lint` and in CI. In
the whole tree it refuses history, review residue, plan steps, a `TODO` with no
ticket, em dashes, curly quotes and filler words. In a comment the branch
touched, it also refuses an ID and anything over forty words. If it refuses something
that is right, fix the checker in its own commit, with one case it must refuse and one it
must allow.

No script can tell an excuse from a reason, so the code review does. It reads
every comment the branch touched (`node scripts/check-comment-style.mjs --since
origin/develop --list`), puts back any reason that the diff deleted, and asks one question of each: **what change to the code
would make this comment unnecessary?** If there is one, make that change before the
merge. It is not a bug and gets no severity.

# How work runs

## Size the ticket

| Size | When | Steps |
| --- | --- | --- |
| **Small** | One clear fault or change, already decided. No new route or screen | Fix, test, visual check, review |
| **Medium** | A ticket or an approved design already decides what the user gets | Short plan, build, visual check, review |
| **Large** | Anything else | Spec with a trial, plan, red team, build, visual check, review |

It is always large if it has a migration, or changes tenant isolation, money, records that
never change, sign-in, the phone's outbox, or a gate that holds a merge, a push or a
deploy. Mistakes there are the ones we could not undo.

Say which size and why, then go on. If the work outgrows its size, move it up.
Related small fixes can share one pull request, with a commit and a test each. One
that turns out not to be small drops out, with a comment on its ticket, and the rest
go on. Its fault then stays with that ticket, unless the branch makes it worse or the
work that is left runs through it.

`make pipeline T=TYRE-123` runs a job to a reviewed pull request. `/ticket` does it by hand.

**First, check that the ticket is still true.** Read it, its comments and the requirements
it names. Find the screen, file or data it starts from. If another ticket blocks it, stop
there and say so.

**Spec.** One page in `docs/superpowers/specs/`: why, what a user sees, what is out, the
constraints, the real choices, and how we will know it works. Where an approved design draws
the screen, write only what differs. Where none does, give the way in, each field, what
saving does, and the empty, failed and refused states. Ask the owner every product question
in one message. The spec covers every line of the ticket's definition of done. Before you
ask to leave one out, try that one by itself. A spec that rests on the live state of Azure
lists the exact reads it needs, and never takes a ticket's word for them. Settle engineering
questions yourself, from a source you opened. Commit the spec. In these pages an approved
spec is one the owner approved. One that went on with a summary can be changed when a
finding shows it is wrong: say so there. The build puts each fact that must last in its
home: a SQL test, an ADR, a `CLAUDE.md` or a runbook. At the hand-over, delete the spec: the
pull request keeps it. A design that open tickets still build from stays until the last of
them is done.

**Trial.** The hard cases of a large ticket are tried in the running app before its spec is
committed. Those are two people at once, an answer that is lost, a weak signal, a small window, and
whatever else could break this design. Build the riskiest part as a throwaway and put it through
each one. With no screen, run it where it will run: two writers at once, a failure halfway, a second
run. Change the design until every case works, then throw the code away. The spec gets a **Trial**
list: each case, how it was run, what happened, what that changed, and the picture or output that
shows it, or why the case cannot happen here. A case only thought through was not tried.

**Plan.** For the builder and the red team. Each task builds, passes the tests of what
it changes, and needs nothing from a later task. It is not committed. A check asks the tool that
owns the format, such as git or a ruleset, before anyone writes a parser. It is proved with one
planted case for each rule and each form that could get past it, and one valid sample that must pass.

**A shared part is built with one page, and reviewed there before another page uses it.** That is
behaviour which the ticket adds or redesigns and several pages or routes will rest on, such as a
component, a hook, or one way to load or save. It comes first in the plan, on the page that asks
most of it, and goes through the whole review loop below.

**A plan has at most eight tasks.** Whoever leads the work cuts a larger ticket into tickets that
each merge by themselves and leave the app whole, and tells the owner. That is not stop 2 below,
because the user still gets all of it. The ticket keeps the first piece. Each other piece gets a
ticket, with a row in `docs/implementation-order.md`, and its lines of the definition of done move
there in Jira. The first ticket and the spec link to it in their place.

**Red team.** A fresh agent attacks the plan before any code exists. Every bug it finds in
the plan is fixed in the plan, small ones included. A ticket, a known gap or a softer
sentence never closes one. If the fix of a Minor would do harm, or the approved spec rules
it out, pass it to the review with that reason. A Critical or Important one like that is a stop.
After a Critical or Important finding a fresh agent reads the whole plan once more. Two rounds
at most.

**Build.** One writer in the checkout at a time. Before the push, the builder reads the
whole diff once against the spec. Then open a draft pull request. CI on the last commit
pushed is the gate, and the pull request leaves draft only when that is green.

**Visual check.** When `make visual-needed` says that the change can alter what somebody sees, a
fresh `visual-checker` uses the running app in a real browser, before the code review. The script
decides, never the author. What it finds are raw findings of that review. `make visual-gate` refuses
a hand-over with no report, or with one older than the last screen change.

**Review.** Nothing that wrote the code reviews it. The reviewer reads the ticket, the spec
and the Decisions in the pull request first. Documents need no review, except a
runbook, whose commands are checked against what they run. A change to instructions
(any `CLAUDE.md`, anything under `.claude/`, this file, `docs/database-rules.md`,
`docs/comments.md`, `docs/lessons.md`, an ADR) gets one review and one fix pass. Hooks,
settings and scripts are code.

## Findings

A bug is behaviour that is wrong for an input or state the system can reach, or a line
that sends its reader to a wrong action. What the app's own database role can run by hand
counts as reachable. On a table whose writes are not yet behind a function, a fault that only
such a command reaches is Minor, and its fix is to move the writes, never another guard.
That does not cover rules 1 to 3, a grant or row security. A false or needless comment is not a
bug: the verifier lists it, and it is corrected or deleted before the merge.

| Class | Meaning | What happens |
| --- | --- | --- |
| **introduced** | The branch made it | Fixed here, with a test that failed first |
| **on-path** | Older, and in code the branch changes or reached through it, or it makes the new feature wrong | The same |
| **spec** | The branch does not do what its ticket, its spec or a requirement they name asks, and the owner has not agreed | The same |
| **unrelated** | Older, and neither | Its own ticket if Critical or Important. A Minor one goes on the standing Minors ticket. One against rules 1 to 3 is fixed here |
| **not a bug** | Everything else | Do it now if it is worth doing. Otherwise drop it. No ticket, no list |

Where only a picture shows a fault, the picture stands for the failed test, and the next visual
check proves the fix.

Four things are always findings: a test or gate that cannot fail, a missing test for
rules 1 to 3, a gap a user can see, and a way for stored data to go wrong. Grade each by the
fault it lets through. Before you rely on a control, new or old, run it and see it refuse
something: reading its setting back is no proof. What an approved spec decides in words is
settled, unless you can show a result it did not foresee.

| Severity | Meaning |
| --- | --- |
| **Critical** | Loses or corrupts data, shows one tenant another's rows, gets money wrong, lets through what a control should stop, or leaves the feature not working |
| **Important** | A user or operator meets wrong behaviour in normal use |
| **Minor** | Wrong only at an edge that fails safe |

A finding is **serious** when it is Critical or Important, and `introduced`, `on-path` or `spec`.

If you cannot choose between Minor and Important, it is Important. On a screen, words or a control
that somebody needs and that are cut off, covered or unreadable are Important, and a difference from
the approved design is a `spec` finding.

Look for the same fault everywhere in the code the branch touches, and fix every place
in one commit. If older code has it too, list the places on one line under Bugs left open,
with the check that would stop them all.

If you cannot make a finding happen, change nothing and say what you tried. A new test
that passes before the fix may be missing the fault, so check that first. Whoever checked
the finding decides that it cannot be reached, never the lead or the author.

## The review loop

1. One review of the whole branch.

   **Five or more serious findings in a first review put the brake on: patch nothing until
   `/design-audit` has judged the whole ticket.** Then do what it says. The owner is asked only if
   something they approved has to change. A first review is the first one of a ticket or of a shared
   part, never a later or an independent one. `make brake-check RUN=<report folder>` says whether
   the brake is on, and refuses a first review with no count. While it is on, `git commit` is
   refused, unless that review gave no count or the branch was rewritten since: then only the call
   with `RUN=` says so.
2. **These block** and start a fix round: an `introduced` or `on-path` Critical or
   Important, a `spec` finding, and anything against rules 1 to 3, whatever its class or
   severity. Open Minors and comments to correct ride along. At most two rounds, and each is
   reviewed on its own commits. A round that changed only words needs no review.
3. If a finding lands on something this run has already fixed once, run `/design-audit` on
   it first, then fix the finding the way that says. A redesign that the approved spec does
   not cover, or that is too big for this review, gets its own ticket, ahead of new work on
   the same code, and the finding still gets its smallest fix here.
4. One last pass takes the comments still to correct, each open Minor that a released build
   can reach, and any in a migration or a gate that this branch adds or changes. Review it only
   if it changed something on the "always large" list above. Fix a finding that blocks, and review that fix.
5. A Minor still open goes in the pull request under **Bugs left open**, one the last pass
   caused above all, for close-out to move to the standing Minors ticket.

Red CI is fixed on the branch whatever its cause, and a round for CI alone is not one of the
two. If `develop` fails the same way and the fix is not small, raise its ticket and stop.
A job that was cancelled, or timed out before its tests began, is run again once. One that
timed out inside a test is a failed test. A failed test is real: never run it again to see
whether it passes. One that fails only sometimes has a cause too, and a later green run
does not close it. If nobody finds the cause, stop for the owner.

## When to stop for the owner

Say in plain words what happened, what needs deciding, the options, which one you
recommend, and what happens if nobody answers.

1. **Product questions**, in one message before the spec. That includes two product
   documents that disagree where no answer settles it. Then the spec of a large ticket, if
   it adds a screen, a flow or a changed requirement that the owner has not settled. A
   repair that changes nothing the owner decided does not wait, even in a migration or
   the phone's outbox: send a short summary of the spec and go on. If the summary holds a
   choice that accepts wrong behaviour or leaves something out, wait for the answer.
2. **Promising less, or reversing the owner.** Undoing something the owner approved,
   delivering less than the ticket or the approved spec, or no longer meeting a requirement
   as written, even one that no user sees, such as security, privacy or how long data is
   kept.
3. **Leaving open** a finding that blocks, or shipping a migration that the running app cannot
   live with. Fixing one needs no permission.
4. **No way forward**: a finding that blocks after the last round, or the same step failed
   twice. Writing to a live environment, or destroying work that is not this run's own.
5. **The merge.** Always the owner's.

For everything else, take the option you would recommend, go on, and list it under Decisions
in the pull request, with the limits you know of on what you chose. An answer counts only when
the owner gives it. Record it as a comment on the ticket the same day, with its items numbered,
and cite it as `TYRE-123 comment 14726 item 3`. If it changes a requirement, put the full new SRS
row in that comment. The run that asked then adds that row to the errata table at the top of SRS
Part 3 itself, checks that nothing else on the page changed, and links the new page version.

## After the merge

A routine runs close-out. Run `/close-out <n>` yourself only when that did not finish, or
something it waited for is done.

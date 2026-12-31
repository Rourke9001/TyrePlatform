---
description: Find a design the repo keeps patching, and check it against the proven way
argument-hint: [mechanism, path or ticket; empty for the whole repo]
---
Audit **$ARGUMENTS**, or the whole repo if that is empty. Report only: do
not fix, commit, push or raise a ticket. Run by itself, it then waits for the owner. Inside a
job, the review loop in `docs/how-work-runs.md` says what comes next.

Judge a **mechanism**: one approach to one problem, in every file that uses it. One that
draws fix after fix is usually fighting its platform, and needs another design.

1. **Find candidates.** For a ticket, take every mechanism that it built or changed, put each
   serious finding of its review under the one it comes from, and skip step 2. Otherwise group
   these signals by mechanism:
   - Review reports, `review-*.md` and `report-*.md` under `.superpowers/sdd/` in the main
     checkout. Two rounds on one mechanism is the strongest signal.
   - Tickets with many `fix(` commits, and the files those keep touching.
   - Specs and ADRs amended again and again, and repeated `docs/lessons.md` entries about
     one tool.
   - Code that works around a platform, stacks flags or timers on one path, or is copied
     three times or more.

2. **Rank** by how many kinds of signal hit, then by the number of fixes. For the whole
   repo, research the top five and list the rest.

3. **Research** each in its own read-only Opus subagent, in parallel. Ask:
   - What does it believe about a library or platform? Check that against the installed
     source and the maker's documentation, citing a URL or `file:line`, never memory.
   - How do the platform and established projects solve this? Does some layer already know
     the answer?
   - Were the past fixes edge cases that a sound design would still have?
   - What would a replacement delete, cost and reverse?

4. **Give one verdict each.** Check every Replace against the code and the rules in
   `CLAUDE.md` yourself.
   - **Sound:** no proven design removes these fixes. Keep it.
   - **Misread:** it rests on a wrong belief. Correct that where it is written.
   - **Replace:** a proven design ends this kind of fix. Name each ADR or ruling it
     reverses. An engineering one changes in the same pull request. One about the product,
     money or risk is the owner's.

5. **Report** to `.superpowers/sdd/<date>-design-audit-<name>/report.md` in the main
   checkout: for each, the evidence, the verdict and the next step. For a Replace, that is
   the design, what it deletes, what it costs, and the open ticket it belongs on. List bugs
   you met apart. For a ticket, once every mechanism has its verdict, end the report with this line,
   in exactly this form, because `make brake-check` reads it:
   `DESIGN: TYRE-123 TYRE-124 checked at <sha>`, with every key of the job and the full SHA of HEAD.
   An audit of less than the whole job never has it.

Reply in plain words: the verdicts, the top Replace and its cost, each bug, and the report
path. Give one proven option for each, not a survey.

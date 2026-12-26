# Contributing

`CLAUDE.md` holds the rules, the commands, and how to name a branch and a commit. This page adds
what a person needs beside it.

## Tracker

Jira is the tracker: `TYRE` at https://rourke9001.atlassian.net. GitHub Issues is off, so that there
is one backlog. The Jira key in a branch's name links the branch, its commits and its pull request
to the ticket.

## Branches

Work reaches `develop` only through a pull request, and the owner merges it. Rebase onto `develop`
only before the first push. After it, merge `develop` in, and only for a conflict or when the
migration check asks.

## Before you push

Run `make check-changed`. CI on the pushed commit runs everything.

## Promoting to `main`

`main` is what production runs, and it moves only by fast-forward to a `develop` commit that has
passed CI (ADR-0004). GitHub's merge button cannot fast-forward, so a workflow closes any pull
request opened into `main`. The owner pushes from their own terminal and then approves the deploy:
`docs/runbooks/environment-release.md`, Promote to production.

If that push is refused as non-fast-forward, something was committed to `main` directly. Find what
is on `main` and not on `develop`, and fix that. Do not force it away.

Going back is a rollback (the runbook's Roll back), never a re-run of an old CI run.

## What gets a change rejected

| Change | What goes wrong |
|---|---|
| Plain `SET` instead of `SET LOCAL` | On a pooled connection, one tenant's context leaks into the next request. |
| A float anywhere near money | The product must reproduce a 2021 valuation to the cent. |
| A tap on a clean tyre beyond its digits, or one elsewhere in capture with no reason in the spec | A slower capture screen fails, whatever it adds. |

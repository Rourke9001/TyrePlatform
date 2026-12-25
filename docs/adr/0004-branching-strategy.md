# ADR-0004: Branching: develop integrates, main mirrors production

- **Status:** Accepted
- **Date:** 2026-08-20

## Decision

Work is cut from `develop` and returns to it only through a pull request, which the owner
merges by squash or rebase. `develop` deploys staging.

`main` is what production runs. It moves only when the owner fast-forwards it, from their own
terminal, to a `develop` commit that has passed CI and staging. Never through a pull request.
`docs/runbooks/environment-release.md`, Promote to production, has the steps.

## Why

- Each environment follows one branch, so an unfinished merge never reaches production and
  what production runs is always one named commit.
- A fast-forward keeps the commit and its hash. Production then deploys the images staging
  passed for that same commit. GitHub's merge button cannot fast-forward: it writes new
  commits, which `develop` does not have.
- One branch with tagged releases is simpler, but then a half-finished merge and the
  released version share a branch.

## What this rules out

- A pull request into `main`. `.github/workflows/close-main-prs.yml` closes it. The ruleset on
  `main` must not ask for a pull request, because that would refuse the fast-forward push too.
- A commit written on `main`. The production deploy refuses one that is not on `develop`,
  or whose images staging has not passed (`scripts/deploy-guard.sh`).
- A merge commit on `develop`. The ruleset on `main` also asks for linear history, so the next
  promotion would be refused.
- Release, hotfix and support branches. An urgent fix takes the same path through `develop`.

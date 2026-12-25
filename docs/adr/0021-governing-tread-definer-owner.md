# ADR-0021: The governing-tread definer runs as the migrating role

- **Status:** Accepted
- **Date:** 2026-10-21

## Decision

`app.refresh_governing_tread` stays owned by the role that runs the
migrations: `postgres` locally and in CI, `tyreadmin` on Azure. Row security
binds neither, so the function's own text keeps it inside one tenant.
`app.active_tenant_ids()` has the same owner for a related reason: with no
tenant bound, row security would hide every tenant from it (ADR-0025).
Every other definer is owned by `app_writer`, which row security binds
(ADR-0024).

## Why

The trigger stores a reading's lowest tread, which the app may not update,
and brings the valuation snapshots into line. Local, CI and Azure run it
under the same rules, so the suite tests what production runs.

Four things keep it inside one tenant: composite foreign keys tie a measurement to its
reading's tenant, the function refuses a mismatch, suite section 65 pins the
tenant in the lowest-tread, latest-reading and fitment lookups, and section 67
shows that the app's login cannot run it or attach it to a table.

An owner that row security binds, such as `app_writer`, lost on three costs.
A write with no tenant bound, such as a seed load, would leave the governing
tread NULL. The check for a mismatch would see nothing to refuse. Query plans
would have to be measured again.

## What this rules out

A migrating role that row security binds. The daily job would visit nobody,
and a load with no tenant bound would leave governing treads NULL. The suite
never runs on a deployed database, so each release reads the owner's bypass
attribute (`docs/runbooks/environment-release.md`, Each release).

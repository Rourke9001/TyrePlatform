# ADR-0025: Scheduled work runs as a Container Apps job under its own database role

- **Status:** Accepted
- **Date:** 2026-11-18

## Decision

- Work on a clock runs as an Azure Container Apps job in each environment. The job runs the
  API's image with `job daily`, once a day at 00:15 South African time.
- It connects as `app_job`, a member of `app_rw` that row-level security binds. Only
  `app_job` may call `app.active_tenant_ids()`, which returns the ids of ACTIVE tenants and
  nothing else.
- It then runs one transaction for each tenant, with that tenant bound. A fleet that fails
  does not stop the others, but it fails the run.
- An alert emails the owner when no success line has appeared for 26 hours. The address is
  given when the platform template is applied and is never committed, because the repo is
  public.

## Why

- **A job has no tenant, and row security then shows it none.** Something has to list the
  fleets. The API's own role must not be able to: it can bind any tenant id it knows, so a
  list of ids would turn one SQL injection into a read of every fleet.
- **The listing runs with its owner's rights,** so its body is the only thing that limits it.
  Suite check 8c pins the body. If the owner ever stops bypassing row security, the listing
  is empty and the job succeeds over no fleets, so each release checks the owner.
- **The alert looks for a missing success, not for a failure,** because a run that never
  started leaves no failure to find. It compares parsed JSON fields, never a piece of text:
  the API writes text that a caller chose into the same log.
- **Azure can start a run while another is still going.** Each tenant's transaction takes a
  lock, so the second run waits and finds nothing left to do.
- An Azure Functions timer was the nearest other choice. It never overlaps, but it needs a
  storage account, a second Go program and a second way to deploy. A timer inside the API
  fails because staging scales to zero and production can run two replicas.

## What this rules out

- A route that runs scheduled work, or any request that acts across tenants.
- Granting `app.active_tenant_ids()` to `app_rw` or `app_login`.
- Azure Communication Services for email. Microsoft retires its email service in September
  2028 and advises against starting on it.

## Still open

- **The email provider.** The API emails no notifications yet. TYRE-243 chooses the provider.
- **A fleet in another time zone.** One run at 00:15 South African time suits fleets on that
  clock. A fleet elsewhere needs its own answer.

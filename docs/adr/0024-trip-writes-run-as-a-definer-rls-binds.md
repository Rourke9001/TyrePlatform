# ADR-0024: A guarded table is written by functions that run as a role row security binds

- **Status:** Accepted
- **Date:** 2026-11-16

## Decision

The app's role, `app_rw`, does not write a guarded table itself. It calls a function that runs
as `SECURITY DEFINER` and belongs to `app_writer`. That role cannot log in, is not a superuser,
does not bypass row security and owns no table.

- Trips and nominations are written by `app.start_trip`, `app.end_trip` and
  `app.nominate_for_task`.
- `app.mark_code_on_sidewall` is the only one that clears `app.tyre.brand_pending`.
- `app_writer` holds only what those functions need. Everything they call, and every trigger
  they fire, runs as `app_writer` too. For a table that a function only locks, it holds
  `UPDATE` on `updated_at` alone: a row lock needs `UPDATE` on some column, and a trigger
  overwrites that one.

To put a table behind functions, take one table in one ticket and move all of its writers
together. Delete only the trigger branches that guarded the direct write. Keep each constraint,
freeze and written-once trigger that binds every role.

## Why

- When the app could also insert a row directly, a trigger had to repeat each function's
  rules. The two copies kept drifting apart. With one way in, a rule is written once.
- Row security still applies inside these functions. Our policies name no role, and the tenant
  comes from a session setting, which stays the same when a function changes role. So a
  function sees only its caller's tenant.
- The nearest other choice was to let the migrating role own them, as ADR-0021 does for one
  trigger function that no caller can run. Row security is off for that role. The app calls
  these functions with ids it chooses, and some of what they call finds a row by id alone.
  Isolation would then hang on the order of the lines in every later edit.
- A flag that the function sets and a trigger checks does not work. The app role can set the
  flag too.

On Azure the migrating role is not a superuser, so it must be a member of `app_writer` to hand
it a function or to replace one. A local superuser skips that rule, so a green local suite does
not prove it. `make db-provision-test` runs the migrations as a role shaped like Azure's.

## What this rules out

- Making the app's roles members of `app_writer`. `SET ROLE` would give them the direct writes
  back.
- Letting `app_writer` own a table. An owner can grant on it, drop it and, unless row security
  is forced, skip it.
- A new role for each function or table. Reuse `app_writer`.
- A trigger that repeats a function's rules for a write that nobody can make any more.
- A policy that names a role or reads the current role. These functions would stop seeing what
  their caller sees. If one is ever needed, decide this again first.

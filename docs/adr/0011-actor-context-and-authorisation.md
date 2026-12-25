# ADR-0011: How the actor is established and the role resolved

- **Status:** Accepted
- **Date:** 2026-08-24

## Decision

A request says who is asking and for which tenant, and nothing more. The database says
what they may do.

- `store.InActorTx` binds the tenant and the person for one transaction. It reads the role,
  the active flag and the depots from the database, under row-level security, on every
  request. ADR-0016 says how a sign-in becomes a tenant and a person.
- A role maps to a set of capabilities, in one table in `api/internal/auth/auth.go`. A
  handler asks for a capability, never for a role.
- A person who is unknown, in another tenant or not active gets the same 403. Something
  outside a person's scope gets the answer that something missing would get, so a refusal
  never says that a record exists.
- A page that a role may not open says what it is, that this role cannot open it and who to
  ask, and gives a way back. It names no record. A menu item the role lacks is not shown.
  TYRE-531 brings every page to this. The web's checks are for display only: the server
  decides on every request (NFR-SEC-006).

## Why

- `app.app_user` stays the one register of who may do what, and a deactivated person loses
  access on their next request.
- A role inside the token lost because it would be a second register, and would stay true
  until the token ran out.
- A wrong or forged tenant fails closed with no special case: the person's row is not
  visible, so nothing is found.
- Fleet controllers and the people who manage tyres and retreads share the `CONTROLLER`
  role, because the SRS has no workshop user (4.3, FR-FIT-018). Capabilities let the two
  jobs be split later with a new role and a row in the table, not a redesign.
- A blank page, to a person sent there by a link, looks like a broken app.

## What this rules out

- A role, a capability or a depot carried in the token.
- A cache of the role that outlives the request. The lookup costs a few queries each time.
  If that ever matters, measure it first.
- Sign-in for `PLATFORM_ADMIN`. Those rows have no tenant, so a tenant session cannot see
  them, and platform staff have no login in the first release.

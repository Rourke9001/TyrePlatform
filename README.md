# Tyre Platform

Multi-tenant tyre management for road transport operators. Drivers capture
tread and pressure per tyre position during a walk-around. Fleet managers get a
live view of condition, estate value and cost per kilometre.

## Quick start

```bash
make db-up        # Postgres 16 in Docker, on port 5433
make db-reset     # schema and regenerated seeds
make db-test      # the verification suite: start here
```

`make db-test` should end with `ALL CHECKS PASSED`. `CLAUDE.md` says which figures it pins.
`make db-test-privileged` runs the checks that need the database's admin to stage them.

Every `make` target uses the database that `PG_DB` names, `tyre` by default. With
`export PG_DB=another`, `make db-reset` makes it and `make db-drop` removes it.

## Layout

```
db/          PostgreSQL 16. The business rules live here.
  migrations/  schema, row security, roles, valuation functions, views
  seeds/       generators, the source of truth for the axle configuration library
  tests/       the verification suite
api/         Go: sign-in, tenant context and transport.
web/         React and Vite: the driver's capture app and the office's screens.
infra/       Bicep, for Azure.
docs/adr/    Architecture decision records.
```

## Where things are

| | |
|---|---|
| Tracker | Jira `TYRE`: https://rourke9001.atlassian.net/jira/software/projects/TYRE |
| Specification | Confluence space `TYRE`: the SRS, POC scope and project brief. It is kept out of this repository on purpose |
| Architecture | `docs/architecture.md` and `docs/adr/` |
| Working agreement | Confluence, Specification, POC Scope & Working Agreement |

Read `CLAUDE.md` first: the rules that always hold, and the commands.

# ADR-0001: Platform stack: Azure, Go API, React PWA, PostgreSQL

- **Status:** Accepted
- **Date:** 2026-08-20

## Decision

- **API:** Go, with `net/http`, `chi` and `pgx`, on Azure Container Apps. No ORM.
- **Web:** a React and Vite PWA on Azure Static Web Apps.
- **Database:** Azure Database for PostgreSQL Flexible Server 16.
- **Around them:** Blob Storage for photographs, Microsoft Entra External ID for
  sign-in, Azure Container Registry, Bicep for the infrastructure, and GitHub Actions
  signing in to Azure with OIDC, so the repo stores no long-lived Azure secret.
- **Our checks of the workflows** read them with `js-yaml`, a dev dependency of `web/`.

## Why

- **The tenant is bound in the same transaction as the queries.** `pgx` keeps the
  connection and the transaction in plain sight. An ORM hides which connection a query
  uses, and a tenant left on a pooled connection would leak into the next request.
- **The API is thin.** The rules about tyres are in SQL, so Go only signs people in,
  binds the tenant and moves bytes.
- **Money stays exact.** Postgres computes it and Go carries it as text.
- **It costs little when idle.** Container Apps can scale to zero, and a small Go binary
  starts fast enough for that to work.
- **Azure was fixed** by the existing subscription. .NET was the nearest other choice. It
  lost because EF Core hides the connection, and using it without EF Core gives up most
  of its advantage.
- **Sign-in is bought, not built,** because the SRS requires an external identity
  provider and the product holds other companies' data (FR-AUT-001).

## What this rules out

An ORM, or any layer that chooses the connection for a query.

## Still open

The web's types for what the API sends are written by hand, so they can drift from the Go
structs. The answer is to generate them from the Go request and response structs, with a
CI check that fails when the generated file differs. Money must come out as a string.

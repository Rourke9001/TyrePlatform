-- ============================================================================
--  app_login reads the schema version /readyz reports (TYRE-434)
--  Implements: ADR-0028; rule 1. Design:
--  docs/superpowers/specs/2026-12-08-migrate-first-deploy-design.md
-- ============================================================================
-- The API connects as app_login, and /readyz reports the version and dirty
-- flag golang-migrate keeps here so the deploy's gate can hold the database
-- to the image's head. The table holds one row and no tenant data, so row
-- security is not in play; suite section 90 pins SELECT as the only grant.
--
-- Written for a migrating role that owns the table without being a
-- superuser, as tyreadmin is on Azure. scripts/provision-tenant.test.sh
-- step 17 runs it as one.

GRANT SELECT ON public.schema_migrations TO app_login;

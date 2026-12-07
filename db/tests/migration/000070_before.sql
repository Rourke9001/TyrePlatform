-- A tenant planted as postgres at version 69, for 000070_after.sql to read
-- once the migration has run (TYRE-152, scripts/provision-tenant.test.sh
-- step 17): it already holds one of the four photograph keys, which the
-- backfill must leave as it is.
INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m70')::uuid, 'Photo Settings Backfill', 'photo-backfill', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
VALUES (md5('m70')::uuid, 'photo_max_per_position', '3'::jsonb, '-infinity');

-- Two tenants planted as postgres at version 75, for 000076_after.sql to
-- read once the migration has run (TYRE-448, scripts/provision-tenant.test.sh
-- step 17): one already holds damage_types, which the backfill must leave as
-- it is, and one holds another key and no damage_types.
INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m76')::uuid, 'Damage Types Kept', 'damage-kept', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m76b')::uuid, 'Damage Types Backfilled', 'damage-backfilled', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from) VALUES
  (md5('m76')::uuid, 'damage_types', '["Scuff"]'::jsonb, '-infinity'),
  (md5('m76b')::uuid, 'tread_reading_count', '3'::jsonb, '-infinity');

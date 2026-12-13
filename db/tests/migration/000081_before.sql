-- Three tenants planted as postgres at version 80, for 000081_after.sql to
-- read once the migration has run (TYRE-509, scripts/provision-tenant.test.sh
-- step 17): one already holds odometer_rate_window_days, which the backfill
-- must leave as it is, and two hold another key and no window. The second of
-- those, m81c, writes a later window of its own once 000081 is up.
INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m81')::uuid, 'Window Kept', 'window-kept', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m81b')::uuid, 'Window Backfilled', 'window-backfilled', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m81c')::uuid, 'Window Then Own', 'window-then-own', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from) VALUES
  (md5('m81')::uuid, 'odometer_rate_window_days', '45'::jsonb, '-infinity'),
  (md5('m81b')::uuid, 'tread_reading_count', '3'::jsonb, '-infinity'),
  (md5('m81c')::uuid, 'tread_reading_count', '3'::jsonb, '-infinity');

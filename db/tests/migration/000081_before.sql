-- Five tenants planted as postgres at version 80, for 000081_after.sql to
-- read once the migration has run (TYRE-509, scripts/provision-tenant.test.sh
-- step 17): one already holds odometer_rate_window_days, which the backfill
-- must leave as it is, and four hold another key and no window. The second of
-- those, m81c, writes a later window of its own once 000081 is up. The last
-- two, m81e and m81f, have a row already standing under the id the backfill
-- derives for them, m81e's in its own tenant and m81f's in m81's, as a raw
-- app_login session can write one (review 1's F1).
INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m81')::uuid, 'Window Kept', 'window-kept', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m81b')::uuid, 'Window Backfilled', 'window-backfilled', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m81c')::uuid, 'Window Then Own', 'window-then-own', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m81e')::uuid, 'Window Id Taken Here', 'window-id-taken-here', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m81f')::uuid, 'Window Id Taken Elsewhere', 'window-id-taken-elsewhere', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from) VALUES
  (md5('m81')::uuid, 'odometer_rate_window_days', '45'::jsonb, '-infinity'),
  (md5('m81b')::uuid, 'tread_reading_count', '3'::jsonb, '-infinity'),
  (md5('m81c')::uuid, 'tread_reading_count', '3'::jsonb, '-infinity'),
  (md5('m81f')::uuid, 'tread_reading_count', '3'::jsonb, '-infinity');
INSERT INTO app.configuration (id, tenant_id, key, value, effective_from) VALUES
  (md5('000081 odometer_rate_window_days ' || md5('m81e')::uuid)::uuid,
   md5('m81e')::uuid, 'tread_reading_count', '3'::jsonb, '-infinity'),
  (md5('000081 odometer_rate_window_days ' || md5('m81f')::uuid)::uuid,
   md5('m81')::uuid, 'tread_reading_count', '3'::jsonb, '-infinity');

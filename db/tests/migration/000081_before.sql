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

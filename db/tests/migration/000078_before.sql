INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m78')::uuid, 'Band Kept', 'band-kept', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m78b')::uuid, 'Band Backfilled', 'band-backfilled', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m78c')::uuid, 'Band Then Own', 'band-then-own', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from) VALUES
  (md5('m78')::uuid, 'forecast_band_slack', '[{"min_readings": 2, "slack_pct": 40}]'::jsonb, '-infinity'),
  (md5('m78b')::uuid, 'tread_reading_count', '3'::jsonb, '-infinity'),
  (md5('m78c')::uuid, 'tread_reading_count', '3'::jsonb, '-infinity');

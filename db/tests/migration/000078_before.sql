-- Two tenants planted as postgres at version 77, for 000078_after.sql to
-- read once the migration has run (TYRE-190 F10, scripts/provision-tenant.test.sh
-- step 17): one already holds forecast_band_slack, which the backfill must
-- leave as it is, and one holds another key and no forecast_band_slack.
INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m78')::uuid, 'Band Kept', 'band-kept', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m78b')::uuid, 'Band Backfilled', 'band-backfilled', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from) VALUES
  (md5('m78')::uuid, 'forecast_band_slack', '[{"min_readings": 2, "slack_pct": 40}]'::jsonb, '-infinity'),
  (md5('m78b')::uuid, 'tread_reading_count', '3'::jsonb, '-infinity');

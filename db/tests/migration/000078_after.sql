-- What 000078's up gives the planted tenants, read as postgres at 78
-- (TYRE-190 F10, scripts/provision-tenant.test.sh step 17): a tenant's own
-- band kept, a configured tenant without one given the default at
-- -infinity, and a tenant with no configuration left alone. Then m78c, given
-- the default too, writes a later band of its own, dated tomorrow, for
-- 000078_down.sql to find.
DO $$
DECLARE got text;
BEGIN
  SELECT string_agg(c.value::text || '@' || c.effective_from, ', ') INTO got
    FROM app.configuration c WHERE c.tenant_id = md5('m78')::uuid AND c.key = 'forecast_band_slack';
  IF got IS DISTINCT FROM '[{"slack_pct": 40, "min_readings": 2}]@-infinity' THEN
    RAISE EXCEPTION 'FAIL M78: m78 holds %, not its own band alone', COALESCE(got, 'none');
  END IF;
  SELECT string_agg(c.value::text || '@' || c.effective_from, ', ') INTO got
    FROM app.configuration c WHERE c.tenant_id = md5('m78b')::uuid AND c.key = 'forecast_band_slack';
  IF got IS DISTINCT FROM '[{"slack_pct": 15, "min_readings": 6}, {"slack_pct": 30, "min_readings": 4}, {"slack_pct": 50, "min_readings": 2}]@-infinity' THEN
    RAISE EXCEPTION 'FAIL M78: m78b holds %, not the default band at -infinity', COALESCE(got, 'none');
  END IF;
  IF EXISTS (SELECT 1 FROM app.configuration c WHERE c.tenant_id = md5('m67-none')::uuid AND c.key = 'forecast_band_slack') THEN
    RAISE EXCEPTION 'FAIL M78: a tenant with no configuration was given forecast_band_slack';
  END IF;
  RAISE NOTICE 'PASS  M78 the up gives each configured tenant without forecast_band_slack the default, keeps a tenant''s own, and leaves an unconfigured tenant alone';
END $$;
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
VALUES (md5('m78c')::uuid, 'forecast_band_slack', '[{"min_readings": 2, "slack_pct": 40}]'::jsonb,
        now() + interval '1 day');

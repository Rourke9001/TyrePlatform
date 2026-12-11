-- The data half of 000078's down, read as postgres at 77 after it
-- (TYRE-190 F10, scripts/provision-tenant.test.sh step 17): the backfilled
-- default is gone, and a tenant's own row stays.
DO $$
DECLARE got text;
BEGIN
  IF EXISTS (SELECT 1 FROM app.configuration c WHERE c.tenant_id = md5('m78b')::uuid AND c.key = 'forecast_band_slack') THEN
    RAISE EXCEPTION 'FAIL M78d: the down left the backfilled forecast_band_slack on m78b';
  END IF;
  SELECT string_agg(c.value::text || '@' || c.effective_from, ', ') INTO got
    FROM app.configuration c WHERE c.tenant_id = md5('m78')::uuid AND c.key = 'forecast_band_slack';
  IF got IS DISTINCT FROM '[{"slack_pct": 40, "min_readings": 2}]@-infinity' THEN
    RAISE EXCEPTION 'FAIL M78d: m78 holds %, not its own band alone', COALESCE(got, 'none');
  END IF;
  RAISE NOTICE 'PASS  M78d the down removes the backfilled default and keeps a tenant''s own row';
END $$;

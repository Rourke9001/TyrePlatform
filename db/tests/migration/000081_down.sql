-- The data half of 000081's down, read as postgres at 80 after it
-- (TYRE-509, scripts/provision-tenant.test.sh step 17): the backfilled 90 is
-- gone, and a tenant's own row stays. A tenant that wrote its own row after
-- the default keeps both, since the up skips a tenant that holds the key and
-- 000069 admits a -infinity row only as a key's first, so a deleted baseline
-- would never come back. A tenant provisioned after the up keeps the row
-- provisioning wrote, though it reads the same as the backfill's
-- (db/CLAUDE.md, a down file never retires what its up did not create), and
-- so does a row of another key under a tenant's derived id.
DO $$
DECLARE got text;
BEGIN
  IF EXISTS (SELECT 1 FROM app.configuration c
              WHERE c.tenant_id = md5('m81b')::uuid AND c.key = 'odometer_rate_window_days') THEN
    RAISE EXCEPTION 'FAIL M81d: the down left the backfilled odometer_rate_window_days on m81b';
  END IF;
  SELECT string_agg(c.value::text || '@' || c.effective_from, ', ') INTO got
    FROM app.configuration c WHERE c.tenant_id = md5('m81')::uuid AND c.key = 'odometer_rate_window_days';
  IF got IS DISTINCT FROM '45@-infinity' THEN
    RAISE EXCEPTION 'FAIL M81d: m81 holds %, not its own window alone', COALESCE(got, 'none');
  END IF;
  SELECT string_agg(c.value::text || '@' || CASE WHEN c.effective_from = '-infinity' THEN '-infinity' ELSE 'later' END,
                    ', ' ORDER BY c.effective_from) INTO got
    FROM app.configuration c WHERE c.tenant_id = md5('m81c')::uuid AND c.key = 'odometer_rate_window_days';
  IF got IS DISTINCT FROM '90@-infinity, 30@later' THEN
    RAISE EXCEPTION 'FAIL M81d: m81c holds %, not 90 at -infinity and its own later row', COALESCE(got, 'none');
  END IF;
  SELECT string_agg(c.value::text || '@' || c.effective_from, ', ') INTO got
    FROM app.configuration c WHERE c.tenant_id = md5('m81d')::uuid AND c.key = 'odometer_rate_window_days';
  IF got IS DISTINCT FROM '90@-infinity' THEN
    RAISE EXCEPTION 'FAIL M81d: m81d holds %, not the 90 provisioning wrote', COALESCE(got, 'none');
  END IF;
  -- m81e's row stands under its derived id with another key, so the up
  -- never wrote it (review 1's F2).
  IF NOT EXISTS (SELECT 1 FROM app.configuration c
                  WHERE c.id = md5('000081 odometer_rate_window_days ' || md5('m81e')::uuid)::uuid
                    AND c.tenant_id = md5('m81e')::uuid AND c.key = 'tread_reading_count') THEN
    RAISE EXCEPTION 'FAIL M81d: the down removed m81e''s tread_reading_count, a row under its derived id the up did not write';
  END IF;
  RAISE NOTICE 'PASS  M81d the down removes the backfilled 90, keeps a tenant''s own row, keeps the default under a tenant''s later row, keeps a provisioned 90 it did not write, and keeps another key''s row under a derived id';
END $$;

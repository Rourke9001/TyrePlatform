-- What 000070's up gives the planted tenants, read as postgres at 70
-- (TYRE-152, scripts/provision-tenant.test.sh step 17): a tenant's own key
-- kept, every missing key at -infinity at its default, and a tenant with no
-- configuration left alone.
DO $$
DECLARE
  defaults constant jsonb := '{"photo_requirement": "optional", "photo_max_per_position": 2, "photo_max_dimension_px": 1600, "photo_jpeg_quality_pct": 70}';
  want jsonb;
  t uuid;
  got text;
BEGIN
  FOREACH t IN ARRAY ARRAY[md5('m70')::uuid, md5('m67')::uuid] LOOP
    want := CASE WHEN t = md5('m70')::uuid THEN defaults || '{"photo_max_per_position": 3}' ELSE defaults END;
    SELECT string_agg(c.key || '=' || c.value::text || '@' || c.effective_from, ', ' ORDER BY c.key) INTO got
      FROM app.configuration c
     WHERE c.tenant_id = t AND c.key LIKE 'photo\_%';
    IF got IS DISTINCT FROM (SELECT string_agg(k || '=' || v::text || '@-infinity', ', ' ORDER BY k)
                               FROM jsonb_each(want) e(k, v)) THEN
      RAISE EXCEPTION 'FAIL M70: tenant % holds %, not one row of each key at -infinity reading %', t, COALESCE(got, 'none'), want;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM app.configuration c WHERE c.tenant_id = md5('m67-none')::uuid AND c.key LIKE 'photo\_%') THEN
    RAISE EXCEPTION 'FAIL M70: a tenant with no configuration was given photograph keys';
  END IF;
  RAISE NOTICE 'PASS  M70 the up gives each configured tenant the keys it lacks at their defaults, keeps its own, and leaves an unconfigured tenant alone';
END $$;

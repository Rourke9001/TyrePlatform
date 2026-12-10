-- What 000076's up gives the planted tenants, read as postgres at 76
-- (TYRE-448, scripts/provision-tenant.test.sh step 17): a tenant's own list
-- kept, a configured tenant without one given the default at -infinity, and
-- a tenant with no configuration left alone.
DO $$
DECLARE got text;
BEGIN
  SELECT string_agg(c.value::text || '@' || c.effective_from, ', ') INTO got
    FROM app.configuration c WHERE c.tenant_id = md5('m76')::uuid AND c.key = 'damage_types';
  IF got IS DISTINCT FROM '["Scuff"]@-infinity' THEN
    RAISE EXCEPTION 'FAIL M76: m76 holds %, not its own list alone', COALESCE(got, 'none');
  END IF;
  SELECT string_agg(c.value::text || '@' || c.effective_from, ', ') INTO got
    FROM app.configuration c WHERE c.tenant_id = md5('m76b')::uuid AND c.key = 'damage_types';
  IF got IS DISTINCT FROM '["Cut", "Bulge", "Puncture", "Uneven wear", "Other"]@-infinity' THEN
    RAISE EXCEPTION 'FAIL M76: m76b holds %, not the default list at -infinity', COALESCE(got, 'none');
  END IF;
  IF EXISTS (SELECT 1 FROM app.configuration c WHERE c.tenant_id = md5('m67-none')::uuid AND c.key = 'damage_types') THEN
    RAISE EXCEPTION 'FAIL M76: a tenant with no configuration was given damage_types';
  END IF;
  RAISE NOTICE 'PASS  M76 the up gives each configured tenant without damage_types the default, keeps a tenant''s own, and leaves an unconfigured tenant alone';
END $$;

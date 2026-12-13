-- What 000081's up gives the planted tenants, read as postgres at 81
-- (TYRE-509, scripts/provision-tenant.test.sh step 17): a tenant's own window
-- kept, a configured tenant without one given 90 at -infinity, and a tenant
-- with no configuration left alone. Then m81c, given 90 too, writes a later
-- window of its own, dated tomorrow, and m81d is provisioned with the
-- shipped 90 at -infinity, a row the up did not write, for 000081_down.sql
-- to find.
DO $$
DECLARE got text;
BEGIN
  SELECT string_agg(c.value::text || '@' || c.effective_from, ', ') INTO got
    FROM app.configuration c WHERE c.tenant_id = md5('m81')::uuid AND c.key = 'odometer_rate_window_days';
  IF got IS DISTINCT FROM '45@-infinity' THEN
    RAISE EXCEPTION 'FAIL M81: m81 holds %, not its own window alone', COALESCE(got, 'none');
  END IF;
  SELECT string_agg(c.value::text || '@' || c.effective_from, ', ') INTO got
    FROM app.configuration c WHERE c.tenant_id = md5('m81b')::uuid AND c.key = 'odometer_rate_window_days';
  IF got IS DISTINCT FROM '90@-infinity' THEN
    RAISE EXCEPTION 'FAIL M81: m81b holds %, not 90 at -infinity', COALESCE(got, 'none');
  END IF;
  IF EXISTS (SELECT 1 FROM app.configuration c
              WHERE c.tenant_id = md5('m67-none')::uuid AND c.key = 'odometer_rate_window_days') THEN
    RAISE EXCEPTION 'FAIL M81: a tenant with no configuration was given odometer_rate_window_days';
  END IF;
  RAISE NOTICE 'PASS  M81 the up gives each configured tenant without odometer_rate_window_days 90, keeps a tenant''s own, and leaves an unconfigured tenant alone';
END $$;
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
VALUES (md5('m81c')::uuid, 'odometer_rate_window_days', '30'::jsonb, now() + interval '1 day');
INSERT INTO app.tenant (id, name, subdomain, timezone, state)
VALUES (md5('m81d')::uuid, 'Window Provisioned', 'window-provisioned', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
VALUES (md5('m81d')::uuid, 'odometer_rate_window_days', '90'::jsonb, '-infinity');

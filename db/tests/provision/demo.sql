-- The demonstration tenant as db/seeds/demo_tenant.sql loads it on
-- tyre_demo (OR-TRN-003, U92, U116; TYRE-374). Runs as postgres; the
-- figures are read under app_login so RLS binds them. Each block raises
-- FAIL D<n>.
\set ON_ERROR_STOP on

-- 1. One tenant, under the fixture's id and the demonstration names, loaded
-- ACTIVE with its horizon at the load date where the fleet is. The load ran
-- in an earlier session, so its date is either this session's or, across the
-- fleet's midnight, the one before.
DO $$
DECLARE
  r record;
  n int;
BEGIN
  SELECT count(*) INTO n FROM app.tenant;
  IF n <> 1 THEN
    RAISE EXCEPTION 'FAIL D1: % tenants, expected 1', n;
  END IF;
  SELECT * INTO r FROM app.tenant;
  IF (r.id, r.name, r.subdomain, r.state::text)
     IS DISTINCT FROM ('11111111-1111-1111-1111-111111111111'::uuid, 'Demonstration Fleet', 'demo', 'ACTIVE')
     OR r.history_horizon IS NULL
     OR r.history_horizon NOT BETWEEN app.tenant_today(r.timezone, now() - interval '1 hour')
                                  AND app.tenant_today(r.timezone) THEN
    RAISE EXCEPTION 'FAIL D1: tenant is %', row_to_json(r);
  END IF;
END $$;

-- 2. Nothing that names the client or lets anyone sign in: no branding row,
-- no consent record (U138), no user with a subject, and the demonstration
-- counter prefix.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.configuration WHERE key = 'branding') THEN
    RAISE EXCEPTION 'FAIL D2: a branding row survived';
  END IF;
  IF EXISTS (SELECT 1 FROM app.tenant_consent) THEN
    RAISE EXCEPTION 'FAIL D2: a consent record exists, and no client agreed to anything';
  END IF;
  IF EXISTS (SELECT 1 FROM app.app_user WHERE subject IS NOT NULL) THEN
    RAISE EXCEPTION 'FAIL D2: % users carry a sign-in subject', (SELECT count(*) FROM app.app_user WHERE subject IS NOT NULL);
  END IF;
  IF (SELECT array_agg(prefix) FROM app.display_code_counter) IS DISTINCT FROM ARRAY['DEMO'] THEN
    RAISE EXCEPTION 'FAIL D2: the counter is not one DEMO row';
  END IF;
END $$;

-- 3 and 4. Every number kept: the same exceptions and value at risk the
-- suite pins on the local fixture (004_tests.sql 59b and 59d).
BEGIN;
SET LOCAL ROLE app_login;
DO $$
DECLARE
  total int;
  urgent int;
  below int;
  running numeric;
  spare numeric;
BEGIN
  PERFORM set_config('app.tenant_id', '11111111-1111-1111-1111-111111111111', true);
  SELECT count(*), count(*) FILTER (WHERE e.urgent), count(*) FILTER (WHERE e.rule_code = 'FR-EXC-020')
    INTO total, urgent, below
    FROM app.v_exception e;
  IF (total, urgent, below) IS DISTINCT FROM (19, 11, 9) THEN
    RAISE EXCEPTION 'FAIL D3: exceptions %/%/%, expected 19/11/9', total, urgent, below;
  END IF;
  SELECT casing_value_at_risk INTO STRICT running FROM app.v_casing_value_at_risk
   WHERE level = 'TENANT' AND position_class = 'RUNNING';
  SELECT casing_value_at_risk INTO STRICT spare FROM app.v_casing_value_at_risk
   WHERE level = 'TENANT' AND position_class = 'SPARE';
  IF (running, spare) IS DISTINCT FROM (16537.50::numeric, 1837.50::numeric) THEN
    RAISE EXCEPTION 'FAIL D4: value at risk R% running, R% spare, expected R16537.50 and R1837.50', running, spare;
  END IF;
END $$;
ROLLBACK;

-- 5. Two groups, so a freshly loaded tenant shows the unit form's picker,
-- and no unit in one, so D3 and D4's figures are the fixture's (TYRE-109).
DO $$
BEGIN
  IF (SELECT array_agg(name || ':' || active ORDER BY name) FROM app.operating_group)
     IS DISTINCT FROM ARRAY['Long haul:true', 'Regional:true'] THEN
    RAISE EXCEPTION 'FAIL D5: the groups are %, not Long haul and Regional, both active',
      (SELECT array_agg(name || ':' || active ORDER BY name) FROM app.operating_group);
  END IF;
  IF EXISTS (SELECT 1 FROM app.vehicle WHERE operating_group_id IS NOT NULL) THEN
    RAISE EXCEPTION 'FAIL D5: a unit holds a group, and the fixture''s units hold none';
  END IF;
END $$;

-- 6. Every date moves by one whole number of days, so the latest sheet is two
-- days before the load day where the fleet is and no unit reads stale
-- (TYRE-510, FR-VAL-021).
DO $$
DECLARE
  t app.tenant;
  h date;
  n int;
  got text;
  hit int;
  total int;
BEGIN
  SELECT * INTO STRICT t FROM app.tenant;
  h := t.history_horizon;
  n := h - 2 - DATE '2026-07-23';
  SELECT string_agg(app.tenant_today(t.timezone, submitted_at)::text, ',' ORDER BY submitted_at)
    INTO got FROM app.inspection;
  IF got IS DISTINCT FROM (h - 27) || ',' || (h - 2) THEN
    RAISE EXCEPTION 'FAIL D6: the inspections fall on %, expected % and %', got, h - 27, h - 2;
  END IF;
  SELECT count(*) FILTER (WHERE purchase_date = DATE '2024-03-01' + n AND received_date = DATE '2024-03-01' + n), count(*)
    INTO hit, total FROM app.tyre;
  IF (hit, total) IS DISTINCT FROM (27, 27) THEN
    RAISE EXCEPTION 'FAIL D6: % of % tyres bought and received on %, expected 27 of 27', hit, total, DATE '2024-03-01' + n;
  END IF;
  SELECT count(*) FILTER (WHERE fitted_at = timestamptz '2025-06-01T06:00:00Z' + n * interval '24 hours'), count(*)
    INTO hit, total FROM app.fitment;
  IF (hit, total) IS DISTINCT FROM (27, 27) THEN
    RAISE EXCEPTION 'FAIL D6: % of % fitments moved by % days, expected 27 of 27', hit, total, n;
  END IF;
  SELECT count(*) INTO hit FROM app.trip
   WHERE id = md5('trip1')::uuid
     AND started_at = ('2025-01-01'::timestamp + n * interval '24 hours') AT TIME ZONE 'Africa/Johannesburg';
  IF hit <> 1 THEN
    RAISE EXCEPTION 'FAIL D6: Melusi''s trip does not start % days after 1 January 2025', n;
  END IF;
END $$;

BEGIN;
SET LOCAL ROLE app_login;
DO $$
DECLARE
  h date;
  fresh int;
  total int;
BEGIN
  PERFORM set_config('app.tenant_id', '11111111-1111-1111-1111-111111111111', true);
  SELECT history_horizon INTO STRICT h FROM app.tenant;
  SELECT count(*) FILTER (WHERE days_since = 2 AND stale = false), count(*)
    INTO fresh, total FROM app.unit_inspection_status(h);
  IF (fresh, total) IS DISTINCT FROM (3, 3) THEN
    RAISE EXCEPTION 'FAIL D6: % of % units inspected two days back and fresh, expected 3 of 3', fresh, total;
  END IF;
END $$;
ROLLBACK;

\echo 'demo: all checks passed'

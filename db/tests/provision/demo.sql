-- The demonstration tenant as db/seeds/demo_tenant.sql loads it on
-- tyre_demo (OR-TRN-003, U92, U116; TYRE-374). Runs as postgres; the
-- figures are read under app_login so RLS binds them. Each block raises
-- FAIL D<n>. It takes the six sign-in variables the load was given
-- (demo_admin_subject, demo_admin_email and the same for driver and
-- controller), and copies them into settings, since psql does not
-- interpolate inside a dollar-quoted body.
\set ON_ERROR_STOP on
\o /dev/null
SELECT set_config('demo.admin_subject', :'demo_admin_subject', false), set_config('demo.admin_email', :'demo_admin_email', false),
       set_config('demo.driver_subject', :'demo_driver_subject', false), set_config('demo.driver_email', :'demo_driver_email', false),
       set_config('demo.controller_subject', :'demo_controller_subject', false), set_config('demo.controller_email', :'demo_controller_email', false);
\o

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

-- 2. Nothing names the client, and only the three demo sign-ins can sign in
-- (TYRE-510, Lead's call 6): no branding row, no consent record (U138), the
-- demonstration counter prefix, and only Demo Driver scoped to a depot.
DO $$
DECLARE
  got text;
  want text;
BEGIN
  IF EXISTS (SELECT 1 FROM app.configuration WHERE key = 'branding') THEN
    RAISE EXCEPTION 'FAIL D2: a branding row survived';
  END IF;
  IF EXISTS (SELECT 1 FROM app.tenant_consent) THEN
    RAISE EXCEPTION 'FAIL D2: a consent record exists, and no client agreed to anything';
  END IF;
  IF (SELECT array_agg(prefix) FROM app.display_code_counter) IS DISTINCT FROM ARRAY['DEMO'] THEN
    RAISE EXCEPTION 'FAIL D2: the counter is not one DEMO row';
  END IF;
  SELECT string_agg(role || ':' || display_name || ':' || subject || ':' || email, ',' ORDER BY role::text)
    INTO got FROM app.app_user WHERE subject IS NOT NULL;
  want := format('CONTROLLER:Demo Controller:%s:%s,DRIVER:Demo Driver:%s:%s,ORG_ADMIN:Demo Admin:%s:%s',
    current_setting('demo.controller_subject'), current_setting('demo.controller_email'),
    current_setting('demo.driver_subject'), current_setting('demo.driver_email'),
    current_setting('demo.admin_subject'), current_setting('demo.admin_email'));
  IF got IS DISTINCT FROM want THEN
    RAISE EXCEPTION 'FAIL D2: the users who can sign in are %, expected %', got, want;
  END IF;
  SELECT string_agg(u.display_name || ':' || d.name, ',' ORDER BY u.display_name)
    INTO got
    FROM app.user_depot ud
    JOIN app.app_user u ON u.tenant_id = ud.tenant_id AND u.id = ud.user_id
    JOIN app.depot d ON d.tenant_id = ud.tenant_id AND d.id = ud.depot_id
   WHERE u.subject IS NOT NULL;
  IF got IS DISTINCT FROM 'Demo Driver:Johannesburg' THEN
    RAISE EXCEPTION 'FAIL D2: the sign-ins'' depot scope is %, expected Demo Driver at Johannesburg alone', got;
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

-- 5. The units grouped as the owner chose (TYRE-510, Product questions 3);
-- D3 and D4 left unchanged prove grouping moves no figure.
DO $$
DECLARE
  got text;
BEGIN
  IF (SELECT array_agg(name || ':' || active ORDER BY name) FROM app.operating_group)
     IS DISTINCT FROM ARRAY['Long haul:true', 'Regional:true'] THEN
    RAISE EXCEPTION 'FAIL D5: the groups are %, not Long haul and Regional, both active',
      (SELECT array_agg(name || ':' || active ORDER BY name) FROM app.operating_group);
  END IF;
  SELECT string_agg(coalesce(g.name, 'none') || ':' || v.fleet_number, ',' ORDER BY coalesce(g.name, 'none'), v.fleet_number)
    INTO got
    FROM app.vehicle v
    LEFT JOIN app.operating_group g ON g.tenant_id = v.tenant_id AND g.id = v.operating_group_id;
  IF got IS DISTINCT FROM 'Long haul:HORSE,Long haul:LINK6,Regional:LINK12' THEN
    RAISE EXCEPTION 'FAIL D5: the units are grouped %, expected Long haul:HORSE,Long haul:LINK6,Regional:LINK12', got;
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

-- 7. A store and a retreader beside the fixture's depot, so a transfer and a
-- dispatch have somewhere to go (TYRE-510, c14629).
DO $$
DECLARE
  got text;
BEGIN
  SELECT string_agg(name || ':' || type, ',' ORDER BY name) INTO got FROM app.depot;
  IF got IS DISTINCT FROM 'Demo Retreaders:RETREADER,Demo Tyre Store:STORE,Johannesburg:DEPOT' THEN
    RAISE EXCEPTION 'FAIL D7: the depots are %', got;
  END IF;
END $$;

-- 8. A 7-day schedule per unit and one open task citing it: the horse's due
-- today, LINK6's three days back and LINK12's in four, each due at the last
-- microsecond of its day where the fleet is (TYRE-510, FR-CFG-017; 000038).
DO $$
DECLARE
  h date;
  tz text;
  n int;
  got text;
BEGIN
  SELECT history_horizon, timezone INTO STRICT h, tz FROM app.tenant;
  SELECT count(*) INTO n FROM app.inspection_schedule;
  SELECT string_agg(v.fleet_number || ':' || s.interval_days || ':' || s.active, ',' ORDER BY v.fleet_number)
    INTO got
    FROM app.inspection_schedule s JOIN app.vehicle v ON v.tenant_id = s.tenant_id AND v.id = s.vehicle_id;
  IF n <> 3 OR got IS DISTINCT FROM 'HORSE:7:true,LINK12:7:true,LINK6:7:true' THEN
    RAISE EXCEPTION 'FAIL D8: % schedules, %', n, got;
  END IF;
  SELECT count(*) INTO n FROM app.inspection_task;
  IF n <> 3 THEN
    RAISE EXCEPTION 'FAIL D8: % tasks, expected 3', n;
  END IF;
  SELECT count(*) FILTER (WHERE k.state = 'OPEN' AND k.schedule_id = s.id) INTO n
    FROM app.inspection_task k
    JOIN app.inspection_schedule s ON s.tenant_id = k.tenant_id AND s.vehicle_id = k.vehicle_id;
  IF n <> 3 THEN
    RAISE EXCEPTION 'FAIL D8: % tasks open and citing their unit''s schedule, expected 3', n;
  END IF;
  SELECT string_agg(v.fleet_number || ':' || ((k.due_at AT TIME ZONE tz)::date - h), ',' ORDER BY v.fleet_number)
    INTO got
    FROM app.inspection_task k JOIN app.vehicle v ON v.tenant_id = k.tenant_id AND v.id = k.vehicle_id;
  IF got IS DISTINCT FROM 'HORSE:0,LINK12:4,LINK6:-3' THEN
    RAISE EXCEPTION 'FAIL D8: the tasks fall due %, in days from the load day', got;
  END IF;
  SELECT count(*) FILTER (WHERE due_at + interval '1 microsecond' = (((due_at AT TIME ZONE tz)::date + 1)::timestamp AT TIME ZONE tz))
    INTO n FROM app.inspection_task;
  IF n <> 3 THEN
    RAISE EXCEPTION 'FAIL D8: % tasks due at the last microsecond of their day, expected 3', n;
  END IF;
END $$;

BEGIN;
SET LOCAL ROLE app_login;
DO $$
DECLARE
  h date;
  tz text;
  n int;
  got text;
BEGIN
  PERFORM set_config('app.tenant_id', '11111111-1111-1111-1111-111111111111', true);
  SELECT history_horizon, timezone INTO STRICT h, tz FROM app.tenant;
  -- The nightly generator adds no task on top of the loaded ones (TYRE-510,
  -- Lead's call 3).
  n := app.generate_inspection_tasks(app.tenant_today(tz));
  IF n <> 0 THEN
    RAISE EXCEPTION 'FAIL D8: the generator added % tasks', n;
  END IF;
  -- The horse's task reads overdue only once the tenant's day has ended, so
  -- a check run after midnight still holds.
  SELECT string_agg(v.fleet_number || ':' || k.overdue, ',' ORDER BY v.fleet_number)
    INTO got
    FROM app.v_inspection_task k JOIN app.vehicle v ON v.tenant_id = k.tenant_id AND v.id = k.vehicle_id;
  IF got IS DISTINCT FROM format('HORSE:%s,LINK12:false,LINK6:true', (app.tenant_today(tz) > h)::text) THEN
    RAISE EXCEPTION 'FAIL D8: overdue reads %', got;
  END IF;
  SELECT count(*) FILTER (WHERE scheduled AND covered) INTO n FROM app.unit_inspection_status(h);
  IF n <> 3 THEN
    RAISE EXCEPTION 'FAIL D8: % units scheduled and covered, expected 3', n;
  END IF;
END $$;
ROLLBACK;

-- 9. The 19/11/9 set raised as records, as 003_seed_fixture.sql raises the
-- fixture tenants' (TYRE-510, TYRE-243).
DO $$
DECLARE
  total int;
  urgent int;
  below int;
  raised int;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE e.severity = 'CRITICAL'), count(*) FILTER (WHERE r.code = 'FR-EXC-020'),
         count(*) FILTER (WHERE e.state = 'RAISED')
    INTO total, urgent, below, raised
    FROM app.exception e JOIN app.exception_rule r ON r.id = e.rule_id;
  IF (total, urgent, below, raised) IS DISTINCT FROM (19, 11, 9, 19) THEN
    RAISE EXCEPTION 'FAIL D9: exception records %/%/%, % raised, expected 19/11/9, all raised', total, urgent, below, raised;
  END IF;
END $$;

-- 10. Melusi's trip on the horse ends at the load instant and Demo Driver's
-- opens then on the horse's rig, because U148 would refuse app.start_trip
-- after the load (TYRE-510, Lead's call 7).
DO $$
DECLARE
  driver uuid;
  controller uuid;
  h date;
  tz text;
  open_trips int;
  handover record;
  melusi record;
BEGIN
  SELECT id INTO STRICT driver FROM app.app_user WHERE subject = current_setting('demo.driver_subject')::uuid;
  SELECT id INTO STRICT controller FROM app.app_user WHERE subject = current_setting('demo.controller_subject')::uuid;
  SELECT history_horizon, timezone INTO STRICT h, tz FROM app.tenant;
  SELECT count(*) INTO open_trips FROM app.trip WHERE ended_at IS NULL;
  IF open_trips <> 1 THEN
    RAISE EXCEPTION 'FAIL D10: % open trips, expected 1', open_trips;
  END IF;
  SELECT k.user_id, v.fleet_number, k.combination_id, k.started_by, k.started_at,
         (SELECT c.id FROM app.combination c
           WHERE c.tenant_id = k.tenant_id AND c.motive_vehicle_id = v.id AND c.effective_to IS NULL) AS rig
    INTO STRICT handover
    FROM app.trip k JOIN app.vehicle v ON v.tenant_id = k.tenant_id AND v.id = k.vehicle_id
   WHERE k.ended_at IS NULL;
  IF (handover.user_id, handover.fleet_number, handover.combination_id, handover.started_by)
     IS DISTINCT FROM (driver, 'HORSE', handover.rig, controller) OR handover.rig IS NULL THEN
    RAISE EXCEPTION 'FAIL D10: the open trip is %, expected Demo Driver on HORSE''s rig, started by Demo Controller', row_to_json(handover);
  END IF;
  SELECT k.ended_at, k.ended_by INTO STRICT melusi
    FROM app.trip k JOIN app.app_user u ON u.tenant_id = k.tenant_id AND u.id = k.user_id
   WHERE u.email = 'melusi@example.invalid';
  IF (melusi.ended_at, melusi.ended_by) IS DISTINCT FROM (handover.started_at, controller) THEN
    RAISE EXCEPTION 'FAIL D10: Melusi''s trip ends %, expected at % by Demo Controller', row_to_json(melusi), handover.started_at;
  END IF;
  IF handover.started_at > now() OR app.tenant_today(tz, handover.started_at) <> h THEN
    RAISE EXCEPTION 'FAIL D10: the handover at % is not on the load day %', handover.started_at, h;
  END IF;
END $$;

-- U148 then holds Demo Driver's next trip on the horse's due tasks.
BEGIN;
SET LOCAL ROLE app_login;
DO $$
DECLARE
  driver uuid;
  n int;
  got text;
BEGIN
  PERFORM set_config('app.tenant_id', '11111111-1111-1111-1111-111111111111', true);
  SELECT id INTO STRICT driver FROM app.app_user WHERE subject = current_setting('demo.driver_subject')::uuid;
  SELECT count(*) FILTER (WHERE app.task_driver_at(id, now()) = driver) INTO n FROM app.inspection_task;
  IF n <> 3 THEN
    RAISE EXCEPTION 'FAIL D10: Demo Driver holds % of the tasks, expected 3', n;
  END IF;
  SELECT string_agg(fleet_number, ',' ORDER BY walk_order) INTO got
    FROM app.trip_start_blockers(md5('veh1')::uuid);
  IF got IS DISTINCT FROM 'HORSE,LINK6' THEN
    RAISE EXCEPTION 'FAIL D10: the horse''s trip is held by %, expected HORSE,LINK6', got;
  END IF;
END $$;
ROLLBACK;

\echo 'demo: all checks passed'

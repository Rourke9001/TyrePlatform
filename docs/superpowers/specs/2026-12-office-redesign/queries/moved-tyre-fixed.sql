-- A trial of slice 8's answer to N4: a problem goes with its tyre when the tyre is moved.
-- moved-tyre.sql shows the fault. This one adds the missing step in its shortest form and runs the same move again.
-- Run on the review copy only. It is one transaction and it is rolled back, so it leaves nothing behind.
--   docker exec -i tyre-pg-review psql -U postgres -d tyre < moved-tyre-fixed.sql
-- SBX-H16 with SBX-T31 and SBX-T32. The worn tyre is SBVOL-TY852 on wheel 10, read at 2.0 mm.
\pset footer off
\set ON_ERROR_STOP on
\set fleet '33333333-3333-3333-3333-333333333333'
\set truck '53a8a292-72c3-19bf-49fc-271d9089affb'
\set trailer '2e9902cc-1a69-eee3-0132-f764a65e9615'
\set second 'ff96e67c-598a-e48f-8d40-34373ca87e84'
\set worn '9fd8c293-b21f-c4b6-7c50-5cc34f1de4ee'
\set wheel9 'e5376db3-33fc-4bb4-81a6-4a553590f3d8'
\set wheel10 '1ce52482-62b8-45be-bc84-cd7c1b9c47cf'
\set sparewheel '3a2525d8-457a-43d0-9f53-37646a925c3e'
\set trailerwheel2 '5daed92e-7c32-4d8a-8a11-a7c7872ef88e'
\set on9 '6c80f1cf-78cf-479e-6a69-3f1d6569f942'
\set onspare 'bd5f0981-828a-6955-f1a7-ecabf9f69966'
\set ontrailer2 'bff5c123-0977-ef45-f55e-1fe3e48f4e16'
BEGIN;

-- The missing step. In the product it stands inside app.evaluate_exceptions, before the pass closes anything, and
-- belongs to app_writer (U281). Here the app's own role gets the right for this one transaction.
GRANT UPDATE (vehicle_id, position_code, is_spare, axle_class) ON app.exception TO app_rw;
CREATE FUNCTION app.trial_follow_the_tyre() RETURNS bigint LANGUAGE sql SET search_path = app, pg_temp AS $$
  WITH followed AS (
    UPDATE app.exception e
       SET vehicle_id = f.vehicle_id, position_code = p.code, is_spare = p.is_spare, axle_class = p.axle_class
      FROM app.fitment f JOIN app.position p ON p.id = f.position_id
     WHERE e.tenant_id = app.current_tenant_id() AND e.state IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED')
       AND e.tyre_id IS NOT NULL AND e.position_code_2 IS NULL          -- one tyre, and not a pair
       AND f.tenant_id = e.tenant_id AND f.tyre_id = e.tyre_id AND f.removed_at IS NULL
       AND NOT app.tyre_holds_position(e.tenant_id, e.tyre_id, e.vehicle_id, e.position_code)
       -- Moved, and not taken off and fitted again later: the tyre's newest event is the rotation.
       AND 'ROTATED' = (SELECT te.type::text FROM app.tyre_event te
                         WHERE te.tenant_id = e.tenant_id AND te.tyre_id = e.tyre_id
                         ORDER BY te.occurred_at DESC, te.recorded_at DESC LIMIT 1)
    RETURNING 1)
  SELECT count(*) FROM followed
$$;
GRANT EXECUTE ON FUNCTION app.trial_follow_the_tyre() TO app_rw;

-- An inspection comes hours after a move. Inside one transaction the clock stands still, so the move is dated back.
CREATE FUNCTION pg_temp.an_hour_ago() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE app.tyre_event SET recorded_at = recorded_at - interval '1 hour' WHERE recorded_at = now();
  SET LOCAL session_replication_role = origin;
END $$;
-- One reading each: [unit, position, tyre, tread].
CREATE FUNCTION pg_temp.inspect(p_truck uuid, p_rig uuid, p_members jsonb, p_readings jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'client_uuid', gen_random_uuid(), 'vehicle_id', p_truck, 'combination_id', p_rig,
    'observed_member_vehicle_ids', p_members, 'task_id', NULL,
    'started_at', now() - interval '6 minutes', 'submitted_at', now() - interval '5 minutes',
    'odometer_km', NULL, 'duration_seconds', 60, 'completeness_pct', 9, 'comment', NULL, 'defect_report', NULL,
    'device_id', 'review', 'app_version', 'review', 'warnings', '[]'::jsonb, 'absent_spares', '[]'::jsonb,
    'readings', (SELECT jsonb_agg(jsonb_build_object(
      'vehicle_id', r->>0, 'position_id', r->>1, 'tyre_id', r->>2, 'pressure_kpa', 800, 'pressure_temperature', 'UNKNOWN',
      'damage_flag', false, 'damage_type', NULL, 'note', NULL, 'tyre_differs', false,
      'treads', jsonb_build_array((r->>3)::numeric, (r->>3)::numeric, (r->>3)::numeric),
      'granularity_mm', 1, 'seconds', 5, 'warnings', '[]'::jsonb)) FROM jsonb_array_elements(p_readings) r))
$$;
SELECT set_config('app.tenant_id', :'fleet', true) IS NOT NULL AS fleet_bound,
       set_config('app.actor_id', 'c8b320df-8f90-ce76-e180-9d35ea293a9c', true) IS NOT NULL AS person_bound;
SELECT c.id AS rig FROM app.combination c JOIN app.combination_member m ON m.combination_id = c.id
 WHERE m.vehicle_id = :'truck' AND c.effective_to IS NULL \gset
-- Somebody has it, so that the trial shows whether that survives the move.
SET LOCAL ROLE app_rw;
SELECT app.assign_exception(id, 'c8b320df-8f90-ce76-e180-9d35ea293a9c') IS NOT NULL AS given_to_the_controller
  FROM app.exception WHERE tyre_id = :'worn' AND state <> 'CLOSED' AND position_code_2 IS NULL;

\echo
\echo Before any move
SELECT count(*) FILTER (WHERE open AND severity = 'CRITICAL') AS urgent, count(*) FILTER (WHERE open) AS open_problems
  FROM app.v_exception_record;
SELECT fleet_number, position_code AS wheel, position_code_2 AS twin, rule_code, state, assignee_id IS NOT NULL AS has_somebody, measure_mm
  FROM app.v_exception_record WHERE open AND tyre_id = :'worn' ORDER BY rule_code;
SAVEPOINT start;

\echo ============ 1. Wheel 10 to wheel 9 ============
SELECT count(*) AS tyres_moved FROM app.rotate_tyres(:'truck', jsonb_build_array(
  jsonb_build_object('tyre_id', :'worn', 'to_position_id', :'wheel9', 'tread_mm', 2.0),
  jsonb_build_object('tyre_id', :'on9', 'to_position_id', :'wheel10', 'tread_mm', 17.0)), jsonb_build_object(:'truck', 243930));
SELECT app.trial_follow_the_tyre() AS problems_that_followed, app.evaluate_exceptions() AS raised_by_the_pass;
SELECT count(*) FILTER (WHERE open AND severity = 'CRITICAL') AS urgent FROM app.v_exception_record;
SELECT e.fleet_number, e.position_code AS wheel, e.position_code_2 AS twin, e.rule_code, e.state, e.assignee_id IS NOT NULL AS has_somebody, x.closed_because
  FROM app.v_exception_record e JOIN app.exception x ON x.id = e.id WHERE e.tyre_id = :'worn' ORDER BY e.rule_code;
\echo The next inspection reads it on wheel 9, at 2 mm again. It has to be the same record
RESET ROLE;
SELECT pg_temp.an_hour_ago();
SET LOCAL ROLE app_rw;
SELECT created FROM app.submit_inspection(pg_temp.inspect(:'truck', NULL, '[]', jsonb_build_array(
  jsonb_build_array(:'truck', :'wheel9', :'worn', 2), jsonb_build_array(:'truck', :'wheel10', :'on9', 17))));
SELECT app.trial_follow_the_tyre() AS problems_that_followed, app.evaluate_exceptions() AS raised_by_the_pass;
SELECT e.position_code AS wheel, e.position_code_2 AS twin, e.rule_code, e.state, e.assignee_id IS NOT NULL AS has_somebody, e.measure_mm,
       x.closed_because, x.inspection_id <> x.raised_inspection_id AS seen_again
  FROM app.v_exception_record e JOIN app.exception x ON x.id = e.id
 WHERE e.tyre_id IN (:'worn', :'on9') ORDER BY e.rule_code, e.state;
ROLLBACK TO start;

\echo ============ 2. Wheel 10 to the spare wheel ============
SET LOCAL ROLE app_rw;
SELECT count(*) AS tyres_moved FROM app.rotate_tyres(:'truck', jsonb_build_array(
  jsonb_build_object('tyre_id', :'worn', 'to_position_id', :'sparewheel', 'tread_mm', 2.0),
  jsonb_build_object('tyre_id', :'onspare', 'to_position_id', :'wheel10', 'tread_mm', 17.0)), jsonb_build_object(:'truck', 243930));
SELECT app.trial_follow_the_tyre() AS problems_that_followed, app.evaluate_exceptions() AS raised_by_the_pass;
SELECT count(*) FILTER (WHERE open AND severity = 'CRITICAL') AS urgent FROM app.v_exception_record;
SELECT e.position_code AS wheel, e.is_spare, e.rule_code, e.state, x.closed_because
  FROM app.v_exception_record e JOIN app.exception x ON x.id = e.id WHERE e.tyre_id = :'worn' ORDER BY e.rule_code;
\echo The next inspection reads the spare at 2 mm. One closes and the other is raised
RESET ROLE;
SELECT pg_temp.an_hour_ago();
SET LOCAL ROLE app_rw;
SELECT created FROM app.submit_inspection(pg_temp.inspect(:'truck', NULL, '[]', jsonb_build_array(
  jsonb_build_array(:'truck', :'sparewheel', :'worn', 2))));
SELECT app.trial_follow_the_tyre() AS problems_that_followed, app.evaluate_exceptions() AS raised_by_the_pass;
SELECT e.position_code AS wheel, e.is_spare, e.rule_code, e.severity, e.state, x.closed_because
  FROM app.v_exception_record e JOIN app.exception x ON x.id = e.id WHERE e.tyre_id = :'worn' ORDER BY e.rule_code;
ROLLBACK TO start;

\echo ============ 3. From the truck to its first trailer, wheel 2 ============
SET LOCAL ROLE app_rw;
SELECT count(*) AS tyres_moved FROM app.rotate_tyres(:'truck', jsonb_build_array(
  jsonb_build_object('tyre_id', :'worn', 'to_vehicle_id', :'trailer', 'to_position_id', :'trailerwheel2', 'tread_mm', 2.0),
  jsonb_build_object('tyre_id', :'ontrailer2', 'to_vehicle_id', :'truck', 'to_position_id', :'wheel10', 'tread_mm', 17.0)),
  jsonb_build_object(:'truck', 243930));
SELECT app.trial_follow_the_tyre() AS problems_that_followed, app.evaluate_exceptions() AS raised_by_the_pass;
SELECT count(*) FILTER (WHERE open AND severity = 'CRITICAL') AS urgent FROM app.v_exception_record;
SELECT e.fleet_number, e.position_code AS wheel, e.rule_code, e.state, x.closed_because
  FROM app.v_exception_record e JOIN app.exception x ON x.id = e.id WHERE e.tyre_id = :'worn' ORDER BY e.rule_code;
\echo The next inspection of the whole rig reads it on the trailer. It has to be the same record
RESET ROLE;
SELECT pg_temp.an_hour_ago();
SET LOCAL ROLE app_rw;
SELECT created FROM app.submit_inspection(pg_temp.inspect(:'truck', :'rig', jsonb_build_array(:'trailer', :'second'), jsonb_build_array(
  jsonb_build_array(:'trailer', :'trailerwheel2', :'worn', 2), jsonb_build_array(:'truck', :'wheel10', :'ontrailer2', 17))));
SELECT app.trial_follow_the_tyre() AS problems_that_followed, app.evaluate_exceptions() AS raised_by_the_pass;
SELECT e.fleet_number, e.position_code AS wheel, e.rule_code, e.state, e.measure_mm, x.closed_because, x.inspection_id <> x.raised_inspection_id AS seen_again
  FROM app.v_exception_record e JOIN app.exception x ON x.id = e.id WHERE e.tyre_id = :'worn' ORDER BY e.rule_code;
ROLLBACK TO start;

\echo ============ 4. Taken off, which is not a move. It closes as it does today ============
SET LOCAL ROLE app_rw;
SELECT app.remove_tyre(f.id, 'worn_to_threshold', 2.0, 243930) IS NOT NULL AS taken_off
  FROM app.fitment f WHERE f.tyre_id = :'worn' AND f.removed_at IS NULL;
SELECT app.trial_follow_the_tyre() AS problems_that_followed, app.evaluate_exceptions() AS raised_by_the_pass;
SELECT e.rule_code, e.state, x.closed_because
  FROM app.v_exception_record e JOIN app.exception x ON x.id = e.id WHERE e.tyre_id = :'worn' ORDER BY e.rule_code;
ROLLBACK;

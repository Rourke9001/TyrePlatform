-- What does it take today to put a slip of the hand right, and what is lost on the way?
-- 1. A worn tyre is recorded as changed on the wrong wheel, and that is put right with the saves there are.
-- 2. The same four saves, with one small rule more in the check that opens problems (slice 8 of the plan).
-- 3. The same slip, taken back in one save that does not exist (TYRE-214, closed until after the pilot).
-- 4. A trailer is taken off its truck because a driver's report was answered wrongly, and is coupled again.
-- Run on the review copy only. It is one transaction and it is rolled back, so it leaves nothing behind.
--   docker exec -i tyre-pg-review psql -U postgres -d tyre < slip-of-the-hand.sql
-- SBX-H16, wheel 10, SBVOL-TY852, read at 2.0 mm. SBX-H02 with SBX-T03 and SBX-T04.
\pset footer off
\set ON_ERROR_STOP on
\set fleet '33333333-3333-3333-3333-333333333333'
\set truck '53a8a292-72c3-19bf-49fc-271d9089affb'
\set worn '9fd8c293-b21f-c4b6-7c50-5cc34f1de4ee'
\set wheel10 '1ce52482-62b8-45be-bc84-cd7c1b9c47cf'
\set report '7435b50c-66f8-4ab7-a934-d460723a6602'
BEGIN;
SELECT set_config('app.tenant_id', :'fleet', true) IS NOT NULL AS fleet_bound,
       set_config('app.actor_id', 'c8b320df-8f90-ce76-e180-9d35ea293a9c', true) IS NOT NULL AS person_bound;
SELECT f.id AS oldfit, f.mount_orientation AS turn FROM app.fitment f WHERE f.tyre_id = :'worn' AND f.removed_at IS NULL \gset
SELECT t.id AS newtyre, t.current_depot_id AS depot, t.last_tread_mm AS newtread
  FROM app.tyre t WHERE t.tenant_id = :'fleet' AND t.state = 'IN_STOCK' AND t.current_depot_id IS NOT NULL ORDER BY t.display_code LIMIT 1 \gset
CREATE TEMP VIEW the_money WITH (security_invoker = true) AS
  SELECT (SELECT tyre_count FROM app.v_estate_valuation WHERE level = 'TENANT' AND location_class = 'ALL') AS tyres,
         (SELECT total_value FROM app.v_estate_valuation WHERE level = 'TENANT' AND location_class = 'ALL') AS all_tyres,
         (SELECT casing_value_at_risk FROM app.v_casing_value_at_risk WHERE level = 'TENANT' AND position_class = 'RUNNING') AS at_risk;
GRANT SELECT ON the_money TO app_rw;
SET LOCAL ROLE app_rw;
-- Somebody has it, so that the trial shows whether that comes back too.
SELECT app.assign_exception(id, 'c8b320df-8f90-ce76-e180-9d35ea293a9c') IS NOT NULL AS given_to_the_controller
  FROM app.exception WHERE tyre_id = :'worn' AND state <> 'CLOSED' AND position_code_2 IS NULL;

\echo
\echo Before
SELECT rule_code, severity, state, raised_at::date AS since, assignee_id IS NOT NULL AS has_somebody, measure_mm
  FROM app.v_exception_record WHERE open AND tyre_id = :'worn' ORDER BY rule_code;
SELECT count(*) FILTER (WHERE open AND severity = 'CRITICAL') AS urgent_in_the_fleet FROM app.v_exception_record;
SELECT f.fitted_at::date AS on_since, f.fitted_odometer FROM app.fitment f WHERE f.tyre_id = :'worn' AND f.removed_at IS NULL;
SELECT * FROM pg_temp.the_money;

\echo The slip: the worn tyre off, one from stock on. Two saves
SELECT app.remove_tyre(:'oldfit', 'worn_to_threshold', 2.0, 243930) IS NOT NULL AS off;
SELECT fitment_id AS newfit FROM app.fit_tyre(:'newtyre', :'truck', :'wheel10', 20.0, 'UNKNOWN', 243930) \gset
SELECT app.evaluate_exceptions() AS raised_by_the_pass;
SAVEPOINT slipped;

\echo
\echo ============ 1. Put right with the saves there are ============
\echo The new one off, the old one into stock, the old one on, the new one into stock. Four saves
SELECT app.remove_tyre(:'newfit', 'correction', 20.0, 243930) IS NOT NULL AS save_1;
SELECT app.return_tyre_to_stock(:'worn', :'depot') IS NOT NULL AS save_2;
SELECT fitment_id IS NOT NULL AS save_3 FROM app.fit_tyre(:'worn', :'truck', :'wheel10', 2.0, :'turn', 243930);
SELECT app.return_tyre_to_stock(:'newtyre', :'depot') IS NOT NULL AS save_4;
SELECT app.evaluate_exceptions() AS raised_by_the_pass;
SAVEPOINT put_right;

\echo After. The tyre is on its wheel again, as worn as before
SELECT rule_code, severity, state, raised_at::date AS since, measure_mm FROM app.v_exception_record WHERE open AND tyre_id = :'worn' ORDER BY rule_code;
SELECT count(*) FILTER (WHERE open AND severity = 'CRITICAL') AS urgent_in_the_fleet FROM app.v_exception_record;
SELECT f.fitted_at::date AS on_since, f.fitted_odometer FROM app.fitment f WHERE f.tyre_id = :'worn' AND f.removed_at IS NULL;
SELECT type, from_state, to_state, compensates_event_id FROM app.tyre_event WHERE tyre_id = :'worn' ORDER BY recorded_at DESC, id LIMIT 3;
SELECT * FROM pg_temp.the_money;

\echo
\echo ============ 2. The same, with one small rule more in the pass ============
\echo A tyre that is back on the wheel it was read on, with no more tread than it was read at, counts as read there
RESET ROLE;
DO $do$
DECLARE
  body text := pg_get_functiondef('app.evaluate_exceptions()'::regprocedure);
  back constant text := $x$(l.position_code_2 IS NULL AND EXISTS (SELECT 1 FROM app.fitment bf
             JOIN app.position bp ON bp.tenant_id = v_tenant AND bp.id = bf.position_id
            WHERE bf.tenant_id = v_tenant AND bf.tyre_id = l.tyre_id AND bf.vehicle_id = l.vehicle_id
              AND bp.code = l.position_code AND bf.removed_at IS NULL AND bf.fitted_tread_mm <= l.measure_mm))$x$;
  was1 constant text := $x$OR (e.closed_because IN ('BY_HAND', 'TYRE_LEFT')
                                 AND e.inspection_id = l.inspection_id)$x$;
  was2 constant text := $x$AND te.type IN ('REMOVED', 'ROTATED') AND te.recorded_at > l.observed_at)$x$;
BEGIN
  IF strpos(body, was1) = 0 OR strpos(body, was2) = 0 THEN RAISE EXCEPTION 'the pass no longer reads as it did'; END IF;
  body := replace(body, was1, $x$OR (e.closed_because = 'BY_HAND' AND e.inspection_id = l.inspection_id)
                             OR (e.closed_because = 'TYRE_LEFT' AND e.inspection_id = l.inspection_id AND NOT $x$ || back || ')');
  body := replace(body, was2, was2 || ' AND NOT ' || back);
  EXECUTE body;
END $do$;
SET LOCAL ROLE app_rw;
SELECT app.evaluate_exceptions() AS raised_by_the_pass;
SELECT app.evaluate_exceptions() AS raised_by_a_second_pass;
SELECT rule_code, severity, state, raised_at::date AS since, assignee_id IS NOT NULL AS has_somebody, measure_mm
  FROM app.v_exception_record WHERE open AND tyre_id = :'worn' ORDER BY rule_code;
SELECT count(*) FILTER (WHERE open AND severity = 'CRITICAL') AS urgent_in_the_fleet FROM app.v_exception_record;
RESET ROLE;
ROLLBACK TO slipped;

\echo
\echo ============ 3. Taken back in one save, which does not exist ============
-- The new function would belong to app_writer. Here the owner of the database stands in for it, with every trigger on but
-- one: the guard of the problems, which would learn this one step.
SELECT e.id AS came_off FROM app.tyre_event e WHERE e.tyre_id = :'worn' AND e.type = 'REMOVED' ORDER BY e.recorded_at DESC LIMIT 1 \gset
SELECT e.id AS went_on FROM app.tyre_event e WHERE e.tyre_id = :'newtyre' AND e.type IN ('FITTED', 'REFITTED') ORDER BY e.recorded_at DESC LIMIT 1 \gset
RESET ROLE;
\echo The new tyre was on for no time at all, so its row ends at the moment it began. The one that came off goes on from that moment
UPDATE app.fitment SET removed_at = fitted_at, removed_odometer = fitted_odometer, removed_tread_mm = fitted_tread_mm, removal_reason = 'correction'
 WHERE id = :'newfit';
INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer, fitted_tread_mm, mount_orientation)
SELECT f.tenant_id, f.tyre_id, f.vehicle_id, f.position_id, f.removed_at, f.removed_odometer, f.removed_tread_mm, f.mount_orientation
  FROM app.fitment f WHERE f.id = :'oldfit';
UPDATE app.tyre SET state = 'FITTED', current_depot_id = NULL WHERE id = :'worn';
UPDATE app.tyre SET state = 'IN_STOCK', current_depot_id = :'depot' WHERE id = :'newtyre';
\echo Each event says which one it takes back
INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, from_state, to_state, reason, compensates_event_id)
VALUES (:'fleet', :'worn', 'REFITTED', now(), 'REMOVED', 'FITTED', 'correction', :'came_off'),
       (:'fleet', :'newtyre', 'RETURNED', now(), 'FITTED', 'IN_STOCK', 'correction', :'went_on');

\echo What the pass does by itself: nothing. The problem stays closed
SET LOCAL ROLE app_rw;
SELECT app.evaluate_exceptions() AS raised_by_the_pass;
SELECT count(*) FILTER (WHERE open AND severity = 'CRITICAL') AS urgent_in_the_fleet FROM app.v_exception_record;
RESET ROLE;

\echo With one new step in the guard: a problem that closed because of the event that was taken back opens again as it was
ALTER TABLE app.exception DISABLE TRIGGER exception_moves_once;
UPDATE app.exception
   SET state = CASE WHEN acknowledged_at IS NULL THEN 'RAISED' ELSE 'ACKNOWLEDGED' END::app.exception_state,
       closed_because = NULL, closed_at = NULL, closed_by = NULL, resolving_event_id = NULL
 WHERE closed_because = 'TYRE_LEFT' AND resolving_event_id = :'came_off';
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE app.exception ENABLE TRIGGER exception_moves_once;
SET LOCAL ROLE app_rw;
SELECT app.evaluate_exceptions() AS raised_by_the_pass;

\echo After. The same problem, the same first day, the same person. The new tyre keeps the 20 mm somebody typed for it, so all tyres are worth R5,150.00 more than before the slip
SELECT rule_code, severity, state, raised_at::date AS since, assignee_id IS NOT NULL AS has_somebody, measure_mm
  FROM app.v_exception_record WHERE open AND tyre_id = :'worn' ORDER BY rule_code;
SELECT count(*) FILTER (WHERE open AND severity = 'CRITICAL') AS urgent_in_the_fleet FROM app.v_exception_record;
SELECT * FROM pg_temp.the_money;
\echo The rows of this wheel. Two of one tyre that touch read as one
SELECT CASE WHEN f.tyre_id = :'worn' THEN 'the worn one' WHEN f.tyre_id = :'newtyre' THEN 'the new one' ELSE 'an earlier one' END AS tyre,
       f.fitted_at, f.fitted_odometer, f.removed_at, f.removal_reason
  FROM app.fitment f WHERE f.vehicle_id = :'truck' AND f.position_id = :'wheel10' ORDER BY f.fitted_at, f.created_at, f.removed_at;
WITH RECURSIVE run AS (
  SELECT f.tyre_id, f.fitted_at, f.fitted_odometer FROM app.fitment f WHERE f.tyre_id = :'worn' AND f.removed_at IS NULL
  UNION ALL
  SELECT p.tyre_id, p.fitted_at, p.fitted_odometer FROM run r JOIN app.fitment p
      ON p.tyre_id = r.tyre_id AND p.vehicle_id = :'truck' AND p.position_id = :'wheel10' AND p.removed_at = r.fitted_at AND p.fitted_at < p.removed_at)
SELECT min(fitted_at)::date AS on_since, min(fitted_odometer) AS fitted_odometer FROM run;
RESET ROLE;
ROLLBACK TO slipped;

\echo
\echo ============ 4. The trailer that was there after all ============
SET LOCAL ROLE app_rw;
SELECT v.fleet_number, c.effective_from FROM app.combination c JOIN app.combination_member m ON m.combination_id = c.id JOIN app.vehicle v ON v.id = m.vehicle_id
 WHERE c.motive_vehicle_id = (SELECT id FROM app.vehicle WHERE fleet_number = 'SBX-H02') AND c.effective_to IS NULL ORDER BY m.sequence;
SELECT app.apply_composition_observation(:'report') AS newrig \gset
\echo The report is answered: the trailer comes off, from the moment of the inspection
SELECT v.fleet_number, c.effective_from FROM app.combination c JOIN app.combination_member m ON m.combination_id = c.id JOIN app.vehicle v ON v.id = m.vehicle_id
 WHERE c.id = :'newrig' ORDER BY m.sequence;
\echo Taken back: the same rig again, from the same moment
SELECT c.motive_vehicle_id AS motive, c.effective_from AS from_then FROM app.combination c WHERE c.id = :'newrig' \gset
SELECT app.end_combination_at(:'newrig', :'from_then') IS NOT NULL AS ended;
SELECT app.create_combination_at(:'motive', (SELECT jsonb_agg(jsonb_build_object('vehicle_id', v.id) ORDER BY v.fleet_number) FROM app.vehicle v WHERE v.fleet_number IN ('SBX-T03', 'SBX-T04')), :'from_then') IS NOT NULL AS coupled_again;
SELECT v.fleet_number, c.effective_from FROM app.combination c JOIN app.combination_member m ON m.combination_id = c.id JOIN app.vehicle v ON v.id = m.vehicle_id
 WHERE c.motive_vehicle_id = :'motive' AND c.effective_to IS NULL ORDER BY m.sequence;
\echo The answer to the report stays: one for each report, written once
SELECT action, note FROM app.composition_observation WHERE warning_id = :'report';
ROLLBACK;

-- Slice 8 adds two rules to the check that opens and closes problems. N4: a problem goes along when its tyre is moved
-- (moved-tyre-fixed.sql). N8: a tyre that is back on the wheel it was read on counts as read there (slip-of-the-hand.sql).
-- This runs both together. They must raise nothing while nothing moves, and a tyre that is moved there and back must keep one
-- problem, with its first day and its person.
-- Run on the review copy only. It is one transaction and it is rolled back, so it leaves nothing behind.
--   docker exec -i tyre-pg-review psql -U postgres -d tyre < moved-and-back.sql
\pset footer off
\set ON_ERROR_STOP on
\set fleet '33333333-3333-3333-3333-333333333333'
\set truck '53a8a292-72c3-19bf-49fc-271d9089affb'
\set worn '9fd8c293-b21f-c4b6-7c50-5cc34f1de4ee'
\set wheel9 'e5376db3-33fc-4bb4-81a6-4a553590f3d8'
\set wheel10 '1ce52482-62b8-45be-bc84-cd7c1b9c47cf'
\set on9 '6c80f1cf-78cf-479e-6a69-3f1d6569f942'
BEGIN;
GRANT UPDATE (vehicle_id, position_code, is_spare, axle_class) ON app.exception TO app_rw;
CREATE FUNCTION app.trial_follow_the_tyre() RETURNS bigint LANGUAGE sql SET search_path = app, pg_temp AS $$
  WITH followed AS (
    UPDATE app.exception e
       SET vehicle_id = f.vehicle_id, position_code = p.code, is_spare = p.is_spare, axle_class = p.axle_class
      FROM app.fitment f JOIN app.position p ON p.id = f.position_id
     WHERE e.tenant_id = app.current_tenant_id() AND e.state IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED')
       AND e.tyre_id IS NOT NULL AND e.position_code_2 IS NULL
       AND f.tenant_id = e.tenant_id AND f.tyre_id = e.tyre_id AND f.removed_at IS NULL
       AND NOT app.tyre_holds_position(e.tenant_id, e.tyre_id, e.vehicle_id, e.position_code)
       AND 'ROTATED' = (SELECT te.type::text FROM app.tyre_event te
                         WHERE te.tenant_id = e.tenant_id AND te.tyre_id = e.tyre_id
                         ORDER BY te.occurred_at DESC, te.recorded_at DESC LIMIT 1)
    RETURNING 1)
  SELECT count(*) FROM followed
$$;
GRANT EXECUTE ON FUNCTION app.trial_follow_the_tyre() TO app_rw;
CREATE FUNCTION pg_temp.a_while_ago() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE app.tyre_event SET recorded_at = recorded_at - interval '10 minutes', occurred_at = occurred_at - interval '10 minutes' WHERE recorded_at > now() - interval '1 day' AND recorded_at <= now();
  UPDATE app.fitment SET fitted_at = fitted_at - interval '10 minutes' WHERE fitted_at > now() - interval '1 day' AND removed_at IS NULL;
  SET LOCAL session_replication_role = origin;
END $$;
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
SELECT set_config('app.tenant_id', :'fleet', true) IS NOT NULL AS fleet_bound,
       set_config('app.actor_id', 'c8b320df-8f90-ce76-e180-9d35ea293a9c', true) IS NOT NULL AS person_bound;
SET LOCAL ROLE app_rw;
SELECT app.assign_exception(id, 'c8b320df-8f90-ce76-e180-9d35ea293a9c') IS NOT NULL AS given
  FROM app.exception WHERE tyre_id = :'worn' AND state <> 'CLOSED' AND position_code_2 IS NULL;
\echo Nothing has moved. The new rule must raise nothing by itself
SELECT app.trial_follow_the_tyre() AS followed, app.evaluate_exceptions() AS raised;
SELECT count(*) FILTER (WHERE open AND severity = 'CRITICAL') AS urgent, count(*) FILTER (WHERE open) AS open_problems FROM app.v_exception_record;

\echo ============ There and back: wheel 10 to 9, and 9 to 10 again ============
SELECT count(*) AS moved FROM app.rotate_tyres(:'truck', jsonb_build_array(
  jsonb_build_object('tyre_id', :'worn', 'to_position_id', :'wheel9', 'tread_mm', 2.0),
  jsonb_build_object('tyre_id', :'on9', 'to_position_id', :'wheel10', 'tread_mm', 17.0)), jsonb_build_object(:'truck', 243930));
SELECT app.trial_follow_the_tyre() AS followed, app.evaluate_exceptions() AS raised;
SELECT position_code AS wheel, rule_code, state, raised_at::date AS since, assignee_id IS NOT NULL AS has_somebody FROM app.v_exception_record WHERE open AND tyre_id = :'worn';
RESET ROLE;
SELECT pg_temp.a_while_ago();
SET LOCAL ROLE app_rw;
SELECT count(*) AS moved_back FROM app.rotate_tyres(:'truck', jsonb_build_array(
  jsonb_build_object('tyre_id', :'worn', 'to_position_id', :'wheel10', 'tread_mm', 2.0),
  jsonb_build_object('tyre_id', :'on9', 'to_position_id', :'wheel9', 'tread_mm', 17.0)), jsonb_build_object(:'truck', 243930));
SELECT app.trial_follow_the_tyre() AS followed, app.evaluate_exceptions() AS raised;
SELECT app.trial_follow_the_tyre() AS followed, app.evaluate_exceptions() AS raised_by_a_second_pass;
SELECT position_code AS wheel, position_code_2 AS twin, rule_code, state, raised_at::date AS since, assignee_id IS NOT NULL AS has_somebody FROM app.v_exception_record WHERE open AND tyre_id = :'worn' ORDER BY rule_code;
SELECT count(*) FILTER (WHERE open AND severity = 'CRITICAL') AS urgent, count(*) FILTER (WHERE open) AS open_problems FROM app.v_exception_record;
ROLLBACK;

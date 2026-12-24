-- How long would the first page's one read take on a fleet with two years of history? (slice 7 of the plan, GET /api/today)
-- The review copy is that fleet: 62 trucks and trailers, 30,354 readings, 1,047 inspections, 287 stored problems.
-- The views are first drafts of the ones slices 6 and 7 describe, made here and rolled back. Everything runs as app_login,
-- the role the API connects with, so row-level security is in every plan.
--   docker exec -i tyre-pg-review psql -U postgres -d tyre < today-read.sql
\pset footer off
\set ON_ERROR_STOP on
BEGIN;

-- Slice 6: one row for each active truck or trailer.
CREATE VIEW app.v_trial_inspection_plan WITH (security_invoker = true) AS
SELECT s.tenant_id, s.vehicle_id, s.fleet_number, s.depot_id, v.unit_kind,
       COALESCE(rig.truck_id, s.vehicle_id) AS truck_id,
       s.last_inspected_at, li.user_id AS last_by, s.interval_days, s.stale,
       task.id AS task_id, task.due_at, task.responsible_user_id AS asked_user_id, task.responsible_via AS asked_because,
       gone.due_at AS due_again,                          -- N5: the inspection that closed the request was taken out
       COALESCE(app.tenant_today(tn.timezone, task.due_at), app.tenant_today(tn.timezone, gone.due_at))
         < app.tenant_today(tn.timezone) AS overdue
  FROM app.v_unit_inspection_status s
  JOIN app.tenant tn ON tn.id = s.tenant_id
  JOIN app.vehicle v ON v.tenant_id = s.tenant_id AND v.id = s.vehicle_id
  LEFT JOIN LATERAL (
       SELECT c.motive_vehicle_id AS truck_id
         FROM app.combination_member cm JOIN app.combination c ON c.tenant_id = cm.tenant_id AND c.id = cm.combination_id
        WHERE cm.tenant_id = s.tenant_id AND cm.vehicle_id = s.vehicle_id AND c.effective_to IS NULL LIMIT 1) rig ON true
  LEFT JOIN LATERAL (
       SELECT i.user_id FROM app.inspection i JOIN app.reading r ON r.inspection_id = i.id
        WHERE r.vehicle_id = s.vehicle_id AND i.state <> 'VOIDED' AND i.submitted_at = s.last_inspected_at LIMIT 1) li ON true
  LEFT JOIN LATERAL (
       SELECT t.id, t.due_at, t.responsible_user_id, t.responsible_via FROM app.v_inspection_task_driver t
        WHERE t.tenant_id = s.tenant_id AND t.vehicle_id = s.vehicle_id AND t.outstanding ORDER BY t.due_at LIMIT 1) task ON true
  LEFT JOIN LATERAL (
       SELECT t.due_at FROM app.inspection_task t JOIN app.inspection i ON i.tenant_id = t.tenant_id AND i.id = t.completed_inspection_id
        WHERE t.tenant_id = s.tenant_id AND t.vehicle_id = s.vehicle_id AND i.state = 'VOIDED' AND i.submitted_at > COALESCE(s.last_inspected_at, '-infinity')
        ORDER BY t.due_at LIMIT 1) gone ON true;

-- Slice 7: the trucks with an urgent problem, in the order the page shows them.
CREATE VIEW app.v_trial_truck_need WITH (security_invoker = true) AS
WITH problem AS (
  SELECT e.tenant_id, e.id, e.vehicle_id, COALESCE(rig.truck_id, e.vehicle_id) AS truck_id, e.raised_at, e.measure_mm, e.measure_pct,
         (e.assignee_id IS NULL AND e.state <> 'ACTIONED') OR (e.state = 'ACTIONED' AND e.observed_at > e.actioned_at) AS needs_somebody
    FROM app.v_exception_record e
    LEFT JOIN LATERAL (
         SELECT c.motive_vehicle_id AS truck_id
           FROM app.combination_member cm JOIN app.combination c ON c.tenant_id = cm.tenant_id AND c.id = cm.combination_id
          WHERE cm.tenant_id = e.tenant_id AND cm.vehicle_id = e.vehicle_id AND c.effective_to IS NULL LIMIT 1) rig ON true
   WHERE e.open AND e.urgent)
SELECT p.tenant_id, p.truck_id, v.fleet_number, v.home_depot_id AS depot_id, count(*) AS urgent,
       count(*) FILTER (WHERE p.needs_somebody) AS nobody_on_it, min(p.raised_at) AS open_since,
       min(p.raised_at) FILTER (WHERE p.needs_somebody) AS waiting_since,
       (array_agg(p.id ORDER BY p.needs_somebody DESC, p.measure_mm NULLS LAST, p.measure_pct NULLS LAST, p.raised_at))[1] AS worst_id,
       (SELECT u.display_name FROM app.trip t JOIN app.app_user u ON u.tenant_id = t.tenant_id AND u.id = t.user_id
         WHERE t.tenant_id = p.tenant_id AND t.vehicle_id = p.truck_id AND t.ended_at IS NULL LIMIT 1) AS driver_name
  FROM problem p JOIN app.vehicle v ON v.tenant_id = p.tenant_id AND v.id = p.truck_id
 GROUP BY p.tenant_id, p.truck_id, v.fleet_number, v.home_depot_id;
GRANT SELECT ON app.v_trial_inspection_plan, app.v_trial_truck_need TO app_rw;

SET LOCAL ROLE app_login;
SELECT set_config('app.tenant_id', '33333333-3333-3333-3333-333333333333', true) IS NOT NULL AS fleet_bound,
       set_config('app.actor_id', 'c8b320df-8f90-ce76-e180-9d35ea293a9c', true) IS NOT NULL AS person_bound, current_user;

\echo
\echo What the two drafts answer, to see that they are worth timing
SELECT fleet_number AS truck, urgent, nobody_on_it, open_since::date, driver_name FROM app.v_trial_truck_need
 ORDER BY (nobody_on_it = 0), waiting_since NULLS LAST, urgent DESC, fleet_number;
SELECT p.fleet_number, app.tenant_today('Africa/Johannesburg', p.due_at) AS due, u.display_name AS asked, p.asked_because
  FROM app.v_trial_inspection_plan p LEFT JOIN app.app_user u ON u.id = p.asked_user_id WHERE p.overdue ORDER BY p.due_at;

\timing on
\echo
\echo ============ Each part, three times. The first is the cold one ============
\echo 1. The trucks with an urgent problem, each with its worst one in full
\o /dev/null
\set part1 'SELECT n.*, w.rule_code, w.position_code, w.display_code, w.measure_mm, w.threshold_mm FROM app.v_trial_truck_need n JOIN app.v_exception_record w ON w.id = n.worst_id ORDER BY (n.nobody_on_it = 0), n.waiting_since'
:part1;
:part1;
:part1;
\o
\echo 2. The late trucks and trailers, with who was asked
\o /dev/null
\set part2 'SELECT p.*, u.display_name FROM app.v_trial_inspection_plan p LEFT JOIN app.app_user u ON u.id = p.asked_user_id WHERE p.overdue ORDER BY p.due_at'
:part2;
:part2;
:part2;
\o
\echo 3. What drivers told the office: trailers, tyres and notes of the last 30 days
\o /dev/null
\set part3 'SELECT (SELECT count(*) FROM app.inspection_warning w JOIN app.inspection i ON i.id = w.inspection_id WHERE w.warning_code = $q$FR-INS-063$q$ AND w.source = $q$SERVER$q$ AND i.state <> $q$VOIDED$q$ AND NOT EXISTS (SELECT 1 FROM app.composition_observation o WHERE o.warning_id = w.id)) AS trailers, (SELECT count(*) FROM app.v_tyre_difference) AS tyres, (SELECT count(*) FROM app.inspection i WHERE i.state <> $q$VOIDED$q$ AND btrim(COALESCE(i.defect_report, $q$$q$)) <> $q$$q$ AND i.submitted_at > now() - interval $q$30 days$q$) AS notes'
:part3;
:part3;
:part3;
\o
\echo 4. How many urgent problems were dealt with inside two days, in the 30 days that ended two days ago
\o /dev/null
\set part4 'SELECT count(*) AS urgent, count(*) FILTER (WHERE LEAST(COALESCE(e.actioned_at, $q$infinity$q$), COALESCE(e.closed_at, $q$infinity$q$)) <= e.raised_at + interval $q$48 hours$q$) AS inside_two_days FROM app.v_exception_record e WHERE e.urgent AND e.raised_at >= now() - interval $q$32 days$q$ AND e.raised_at < now() - interval $q$2 days$q$'
:part4;
:part4;
:part4;
\o
\echo 5. What was looked at: trucks, tyres read, tyres not read
\o /dev/null
\set part5 'SELECT (SELECT count(*) FROM app.vehicle v WHERE v.status = $q$ACTIVE$q$ AND v.unit_kind <> $q$TRAILER$q$) AS trucks, count(*) FILTER (WHERE r.reading_id IS NOT NULL) AS tyres_read, count(*) FILTER (WHERE r.reading_id IS NULL) AS tyres_not_read FROM app.fitment f JOIN app.position p ON p.id = f.position_id LEFT JOIN app.v_latest_reading r ON r.vehicle_id = f.vehicle_id AND r.position_code = p.code AND r.tyre_id = f.tyre_id WHERE f.removed_at IS NULL'
:part5;
:part5;
:part5;
\o
\timing off
ROLLBACK;

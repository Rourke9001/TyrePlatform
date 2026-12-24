-- How long would the truck page's one read take on a fleet with two years of history? (slice 10, GET /api/vehicles/{id}/now)
-- Today the same page sends 18 requests for a truck with two trailers. Same copy and same rules as today-read.sql.
--   docker exec -i tyre-pg-review psql -U postgres -d tyre < truck-now-read.sql
\pset footer off
\set ON_ERROR_STOP on
BEGIN;
-- A first draft of app.v_wheel_now. The reading comes from where today's page finds it (api/internal/httpapi/units.go:307-321).
CREATE VIEW app.v_trial_wheel_now WITH (security_invoker = true) AS
SELECT v.tenant_id, v.id AS vehicle_id, p.id AS position_id, p.code, p.sequence, p.is_spare, p.axle_number, p.side, p.slot,
       f.id AS fitment_id, f.tyre_id, t.display_code, s.name AS size, f.fitted_at,
       COALESCE(lr.governing_tread_mm, f.fitted_tread_mm) AS tread_mm,
       CASE WHEN lr.reading_id IS NOT NULL THEN 'INSPECTED' WHEN f.fitted_tread_mm IS NOT NULL THEN 'WHEN_FITTED' END AS how,
       ir.measurements, ir.anatomy, ir.orientation_known, ir.governing_ordinal, lr.pressure_kpa, lr.submitted_at, lr.inspection_id, lr.read_by,
       pr.problems,
       CASE WHEN f.tyre_id IS NULL THEN CASE WHEN p.is_spare THEN 'NO_SPARE' ELSE 'NOT_READ' END
            WHEN pr.urgent THEN 'URGENT'
            WHEN COALESCE(lr.governing_tread_mm, f.fitted_tread_mm) <= (app.config_for(v.tenant_id, 'removal_threshold_mm', now()) #>> '{}')::numeric THEN 'URGENT'
            WHEN pr.problems IS NOT NULL THEN 'WATCH'
            WHEN lr.reading_id IS NULL AND f.fitted_tread_mm IS NULL THEN 'NOT_READ'
            ELSE 'OK' END AS word
  FROM app.vehicle v
  JOIN app.position p ON p.tenant_id = v.tenant_id AND p.configuration_id = v.configuration_id
  LEFT JOIN app.fitment f ON f.tenant_id = v.tenant_id AND f.position_id = p.id AND f.vehicle_id = v.id AND f.removed_at IS NULL
  LEFT JOIN app.tyre t ON t.tenant_id = v.tenant_id AND t.id = f.tyre_id
  LEFT JOIN app.tyre_size s ON s.id = t.size_id
  LEFT JOIN LATERAL (
       SELECT d.governing_tread_mm, d.submitted_at, d.inspection_id, d.reading_id, d.pressure_kpa, u.display_name AS read_by
         FROM app.v_reading_detail d JOIN app.inspection i ON i.id = d.inspection_id JOIN app.app_user u ON u.id = i.user_id
        WHERE d.tyre_id = f.tyre_id AND d.vehicle_id = v.id AND d.submitted_at >= f.fitted_at AND d.governing_tread_mm IS NOT NULL
        ORDER BY d.submitted_at DESC, i.received_at DESC, d.inspection_id, d.reading_id LIMIT 1) lr ON true
  LEFT JOIN app.v_inspection_reading ir ON ir.reading_id = lr.reading_id
  LEFT JOIN LATERAL (
       SELECT bool_or(e.urgent) AS urgent,
              jsonb_agg(jsonb_build_object('id', e.id, 'rule', e.rule_code, 'severity', e.severity, 'state', e.state, 'mm', e.measure_mm,
                        'pct', e.measure_pct, 'assignee', e.assignee_name, 'twin', e.position_code_2)) AS problems
         FROM app.v_exception_record e
        WHERE e.tenant_id = v.tenant_id AND e.vehicle_id = v.id AND e.open AND p.code IN (e.position_code, e.position_code_2)) pr ON true;
GRANT SELECT ON app.v_trial_wheel_now TO app_rw;

SET LOCAL ROLE app_login;
SELECT set_config('app.tenant_id', '33333333-3333-3333-3333-333333333333', true) IS NOT NULL AS fleet_bound,
       set_config('app.actor_id', 'c8b320df-8f90-ce76-e180-9d35ea293a9c', true) IS NOT NULL AS person_bound, current_user;
\set rig '(SELECT cm.vehicle_id FROM app.combination c JOIN app.combination_member cm ON cm.combination_id = c.id JOIN app.vehicle t ON t.id = c.motive_vehicle_id WHERE t.fleet_number = $q$SBX-H16$q$ AND c.effective_to IS NULL)'
\echo
\echo What it answers for SBX-H16 with its two trailers
SELECT v.fleet_number, count(*) AS wheels, count(w.tyre_id) AS tyres, count(*) FILTER (WHERE w.word = 'URGENT') AS urgent,
       count(*) FILTER (WHERE w.word = 'WATCH') AS watch, count(*) FILTER (WHERE w.word = 'OK') AS ok
  FROM app.v_trial_wheel_now w JOIN app.vehicle v ON v.id = w.vehicle_id WHERE w.vehicle_id IN :rig GROUP BY 1 ORDER BY 1;
\timing on
\echo
\echo All the wheels of the three, three times
\o /dev/null
SELECT * FROM app.v_trial_wheel_now w WHERE w.vehicle_id IN :rig;
SELECT * FROM app.v_trial_wheel_now w WHERE w.vehicle_id IN :rig;
SELECT * FROM app.v_trial_wheel_now w WHERE w.vehicle_id IN :rig;
\o
\echo What holds its next trip, three times
\o /dev/null
SELECT * FROM app.trip_start_blockers((SELECT id FROM app.vehicle WHERE fleet_number = 'SBX-H16'), '{}');
SELECT * FROM app.trip_start_blockers((SELECT id FROM app.vehicle WHERE fleet_number = 'SBX-H16'), '{}');
SELECT * FROM app.trip_start_blockers((SELECT id FROM app.vehicle WHERE fleet_number = 'SBX-H16'), '{}');
\o
\timing off
ROLLBACK;

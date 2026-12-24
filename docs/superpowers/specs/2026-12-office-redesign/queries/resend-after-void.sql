-- Two questions about an inspection that the office takes out.
--   1. The phone holds a second one that was refused inside four hours. Is it accepted afterwards? (slice 11b)
--   2. Does the late truck come back into the list of late trucks? (slice 6, ruling U155)
-- Run on the review copy only. It is one transaction and it is rolled back, so it leaves nothing behind.
--   docker exec -i tyre-pg-review psql -U postgres -d tyre < resend-after-void.sql
-- SBX-H15 is on a trip with Test Driver Four, and its request was due on 19 December.
\pset footer off
BEGIN;
SET LOCAL ROLE app_rw;
SELECT set_config('app.tenant_id', '33333333-3333-3333-3333-333333333333', true) IS NOT NULL AS fleet_bound,
       set_config('app.actor_id', 'b1eaa221-6600-eae3-31ae-2e2d312f46f7', true) IS NOT NULL AS driver_bound;

-- Two inspections of the same truck, one minute apart, both sent for the same request.
SELECT set_config('review.' || n.name, jsonb_build_object(
         'client_uuid', gen_random_uuid(), 'vehicle_id', '99a55d3c-2cab-58db-b720-05518da3f21e', 'combination_id', NULL,
         'observed_member_vehicle_ids', '[]'::jsonb, 'task_id', 'eecfca23-06db-4e0c-9051-bc58b56fdf91',
         'started_at', now() - make_interval(mins => n.ago + 1), 'submitted_at', now() - make_interval(mins => n.ago),
         'odometer_km', NULL, 'duration_seconds', 60, 'completeness_pct', 9, 'comment', NULL, 'defect_report', NULL,
         'device_id', 'review', 'app_version', 'review', 'warnings', '[]'::jsonb, 'absent_spares', '[]'::jsonb,
         'readings', jsonb_build_array(jsonb_build_object(
           'vehicle_id', '99a55d3c-2cab-58db-b720-05518da3f21e', 'position_id', 'ea0bbe81-d557-4109-97f0-a884bf7e65a2',
           'tyre_id', 'a1849ba3-8f16-442e-2c73-d5ed8d842aeb', 'pressure_kpa', 800, 'pressure_temperature', 'UNKNOWN',
           'damage_flag', false, 'damage_type', NULL, 'note', NULL, 'tyre_differs', false, 'treads', '[14,14,14]'::jsonb,
           'granularity_mm', 1, 'seconds', 5, 'warnings', '[]'::jsonb)))::text, true) IS NOT NULL AS prepared, n.name
  FROM (VALUES ('first', 10), ('second', 9)) AS n(name, ago);

\echo
\echo Before anything is sent
SELECT (SELECT count(*) FROM app.v_inspection_task WHERE overdue) AS late_in_the_fleet,
       (SELECT state FROM app.inspection_task WHERE id = 'eecfca23-06db-4e0c-9051-bc58b56fdf91') AS request,
       (SELECT count(*) FROM app.trip_start_blockers('99a55d3c-2cab-58db-b720-05518da3f21e')) AS holds_the_next_trip;

\echo The driver sends the first one
SELECT created FROM app.submit_inspection(current_setting('review.first')::jsonb);
SELECT (SELECT count(*) FROM app.v_inspection_task WHERE overdue) AS late_in_the_fleet,
       (SELECT state FROM app.inspection_task WHERE id = 'eecfca23-06db-4e0c-9051-bc58b56fdf91') AS request;

\echo The driver sends the second one, a minute younger
DO $$
BEGIN
  PERFORM app.submit_inspection(current_setting('review.second')::jsonb);
  RAISE NOTICE 'accepted';
EXCEPTION WHEN SQLSTATE 'TY003' THEN
  RAISE NOTICE 'refused, TY003: %', SQLERRM;
END $$;

\echo The controller takes the first one out
SELECT set_config('app.actor_id', 'c8b320df-8f90-ce76-e180-9d35ea293a9c', true) IS NOT NULL AS controller_bound;
SELECT app.void_inspection((SELECT completed_inspection_id FROM app.inspection_task
                             WHERE id = 'eecfca23-06db-4e0c-9051-bc58b56fdf91'), 'Wrong truck');
SELECT (SELECT count(*) FROM app.v_inspection_task WHERE overdue) AS late_in_the_fleet,
       (SELECT state FROM app.inspection_task WHERE id = 'eecfca23-06db-4e0c-9051-bc58b56fdf91') AS request,
       (SELECT count(*) FROM app.trip_start_blockers('99a55d3c-2cab-58db-b720-05518da3f21e')) AS holds_the_next_trip,
       (SELECT s.last_inspected_at::date FROM app.v_unit_inspection_status s
         WHERE s.vehicle_id = '99a55d3c-2cab-58db-b720-05518da3f21e') AS last_one_that_counts;

\echo The driver presses Sync now, and the phone sends the second one again
SELECT set_config('app.actor_id', 'b1eaa221-6600-eae3-31ae-2e2d312f46f7', true) IS NOT NULL AS driver_bound;
SELECT app.actor_could_capture(current_setting('review.second')::jsonb) AS the_route_lets_it_in;
SELECT created FROM app.submit_inspection(current_setting('review.second')::jsonb);
SELECT s.last_inspected_at::date AS last_one_that_counts
  FROM app.v_unit_inspection_status s WHERE s.vehicle_id = '99a55d3c-2cab-58db-b720-05518da3f21e';
SELECT k.state AS request, i.state AS the_inspection_it_names
  FROM app.inspection_task k JOIN app.inspection i ON i.id = k.completed_inspection_id
 WHERE k.id = 'eecfca23-06db-4e0c-9051-bc58b56fdf91';
ROLLBACK;

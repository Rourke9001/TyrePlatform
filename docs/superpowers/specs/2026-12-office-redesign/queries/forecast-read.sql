-- How long does "about when will this tyre have to come off" take? (slice 7, one line on the first page. Slice 10, a tyre's panel)
-- The same copy and the same rules as truck-now-read.sql: the app's own role, one fleet, nothing is kept.
--   docker exec -i tyre-pg-review psql -U postgres -d tyre < forecast-read.sql
-- 24 December 2026: 1.2 s for the whole fleet, 1.0 s for one truck with two trailers, 10 ms for one tyre.
\pset footer off
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE app_login;
SELECT set_config('app.tenant_id', '33333333-3333-3333-3333-333333333333', true) IS NOT NULL AS fleet_bound,
       set_config('app.actor_id', 'c8b320df-8f90-ce76-e180-9d35ea293a9c', true) IS NOT NULL AS person_bound, current_user;
\set rig '(SELECT cm.vehicle_id FROM app.combination c JOIN app.combination_member cm ON cm.combination_id = c.id JOIN app.vehicle t ON t.id = c.motive_vehicle_id WHERE t.fleet_number = $q$SBX-H05$q$ AND c.effective_to IS NULL)'
\set wheel '(SELECT ft.tyre_id FROM app.fitment ft JOIN app.vehicle v ON v.id = ft.vehicle_id JOIN app.position p ON p.id = ft.position_id WHERE v.fleet_number = $q$SBX-H05$q$ AND p.code = $q$7$q$ AND ft.removed_at IS NULL)'
\echo
\echo What the view knows about the wheels of SBX-H05 and its two trailers
SELECT f.forecast_status, count(*) AS wheels, min(f.earliest_removal_date) AS first_day, max(f.latest_removal_date) AS last_day,
       min(f.reading_count) AS fewest_readings, max(f.reading_count) AS most_readings
  FROM app.v_removal_forecast f WHERE f.vehicle_id IN :rig GROUP BY 1 ORDER BY 1;
\echo
\echo Wheel 7 of SBX-H05
SELECT f.current_tread_mm, f.earliest_removal_date, f.latest_removal_date, f.reading_count
  FROM app.v_removal_forecast f WHERE f.tyre_id = :wheel;
\timing on
\echo
\echo The whole fleet: tyres in use that wear down to the limit within 30 days
SELECT count(*) AS tyres FROM app.v_removal_forecast f
 WHERE f.forecast_status = 'FORECAST' AND NOT f.is_spare AND f.earliest_removal_date - current_date <= 30;
\echo
\echo One truck with its two trailers, twice
\o /dev/null
SELECT * FROM app.v_removal_forecast f WHERE f.vehicle_id IN :rig;
SELECT * FROM app.v_removal_forecast f WHERE f.vehicle_id IN :rig;
\o
\echo
\echo One tyre, twice
\o /dev/null
SELECT * FROM app.v_removal_forecast f WHERE f.tyre_id = :wheel;
SELECT * FROM app.v_removal_forecast f WHERE f.tyre_id = :wheel;
\o
\timing off
ROLLBACK;

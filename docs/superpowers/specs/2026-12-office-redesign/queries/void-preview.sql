-- Can the server say, before an inspection is taken out, what taking it out would change? This does it and undoes it:
-- the same function and the same pass as the save, in one transaction that is rolled back.
-- Run on the review copy only. It leaves nothing behind.
--   docker exec -i tyre-pg-review psql -U postgres -d tyre < void-preview.sql
-- The newest inspection of SBX-H16, sent on 21 December: 29 readings on the truck and its two trailers.
\pset footer off
BEGIN;
SET LOCAL ROLE app_rw;
SELECT set_config('app.tenant_id', '33333333-3333-3333-3333-333333333333', true) IS NOT NULL AS fleet_bound,
       set_config('app.actor_id', 'c8b320df-8f90-ce76-e180-9d35ea293a9c', true) IS NOT NULL AS controller_bound;

CREATE TEMP TABLE before_it ON COMMIT DROP AS
  SELECT e.id, v.fleet_number, e.position_code, er.name AS problem, e.severity, e.state
    FROM app.exception e
    JOIN app.exception_rule er ON er.id = e.rule_id
    JOIN app.vehicle v ON v.id = e.vehicle_id
   WHERE e.state IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED');
CREATE TEMP TABLE seen_before ON COMMIT DROP AS
  SELECT v.fleet_number, l.inspection_id, l.submitted_at::date AS day
    FROM app.v_latest_unit_inspection l JOIN app.vehicle v ON v.id = l.vehicle_id;

\echo What it read
SELECT v.fleet_number, count(*) AS readings
  FROM app.reading r JOIN app.vehicle v ON v.id = r.vehicle_id
 WHERE r.inspection_id = '984907a8-4990-07f8-f929-fa07090acad0' GROUP BY 1 ORDER BY 1;

\timing on
SELECT app.void_inspection('984907a8-4990-07f8-f929-fa07090acad0', 'To see what would change');
SELECT app.evaluate_exceptions() AS problems_that_come;
\timing off

\echo Problems that would close
SELECT b.fleet_number, b.severity, count(*) AS problems, min(e.closed_because::text) AS because
  FROM before_it b JOIN app.exception e ON e.id = b.id
 WHERE e.state = 'CLOSED' GROUP BY 1, 2 ORDER BY 1, 2;

\echo Problems that would come
SELECT v.fleet_number, e.severity, count(*) AS problems
  FROM app.exception e JOIN app.vehicle v ON v.id = e.vehicle_id
 WHERE e.state = 'RAISED' AND NOT EXISTS (SELECT 1 FROM before_it b WHERE b.id = e.id) GROUP BY 1, 2 ORDER BY 1, 2;

\echo The day of the readings that would count then
SELECT s.fleet_number, s.day AS now, l.submitted_at::date AS afterwards
  FROM seen_before s JOIN app.vehicle v ON v.fleet_number = s.fleet_number
  LEFT JOIN app.v_latest_unit_inspection l ON l.vehicle_id = v.id
 WHERE s.inspection_id = '984907a8-4990-07f8-f929-fa07090acad0' ORDER BY 1;
ROLLBACK;

\echo Afterwards the inspection still stands
SELECT state FROM app.inspection WHERE id = '984907a8-4990-07f8-f929-fa07090acad0';

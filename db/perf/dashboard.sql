\set ON_ERROR_STOP on
\timing on
SET search_path = app, public;
SET app.tenant_id = '33333333-3333-3333-3333-333333333333';

DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM app.reading;
  IF n < 10000 THEN
    RAISE EXCEPTION 'this tenant holds % readings, which is not the volume tenant. Run `make db-volume` first', n;
  END IF;
  SELECT count(*) INTO n FROM app.v_exception_record WHERE open;
  IF n < 200 THEN
    RAISE EXCEPTION 'this tenant holds % open exception records, too few to measure the list. Run `make db-reset db-volume` first', n;
  END IF;
END $$;

BEGIN;

\echo '== casing value at risk'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM app.v_casing_value_at_risk;
\echo '== estate valuation'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM app.v_estate_valuation;
\echo '== exceptions'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM app.v_exception;
\echo '== exception records (the open list)'
EXPLAIN (ANALYZE, BUFFERS)
SELECT e.id, e.rule_code, e.rule_name, e.severity::text, e.urgent, e.state::text, e.open,
       e.subject_type, e.subject_id, e.vehicle_id, e.fleet_number, e.unit_label,
       e.depot_id, e.axle_class::text, e.position_code, e.position_code_2, e.is_spare,
       e.tyre_id, e.display_code, e.inspection_id, e.observed_at, app.tenant_days_since(e.observed_at),
       e.measure_mm::float8, e.measure_pct::float8, e.threshold_mm::float8, e.threshold_pct::float8,
       e.detail, e.raised_at, e.assignee_id, e.assignee_name, e.acknowledged_at, e.actioned_at, e.closed_at
  FROM app.v_exception_record e
 WHERE e.open
   AND EXISTS (SELECT 1 FROM app.vehicle sv WHERE sv.id = e.vehicle_id)
 ORDER BY e.open DESC, e.closed_at DESC, e.urgent DESC, e.raised_at,
          regexp_replace(regexp_replace(e.fleet_number, '(\d+)', '00000000000000000000\1', 'g'), '\d*(\d{20})', '\1', 'g'), e.fleet_number,
          e.position_code IS NULL, e.is_spare, length(e.position_code), e.position_code, e.id;
\echo '== tyres at risk'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM app.v_tyre_at_risk;
\echo '== unit inspection status'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM app.v_unit_inspection_status;
\echo '== inspection tasks (overdue)'
EXPLAIN (ANALYZE, BUFFERS) SELECT count(*) FROM app.v_inspection_task WHERE overdue;
\echo '== pending composition reports'
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*)
  FROM app.inspection_warning w
  JOIN app.inspection i ON i.id = w.inspection_id
 WHERE w.warning_code = 'FR-INS-063' AND w.source = 'SERVER' AND i.state <> 'VOIDED'
   AND NOT EXISTS (SELECT 1 FROM app.composition_observation o WHERE o.warning_id = w.id);
\echo '== inflation compliance, 30 days to the anchor'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM app.inflation_compliance(DATE '2026-08-02', DATE '2026-09-01');
\echo '== tread distribution'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM app.v_tread_distribution;
\echo '== removal forecast'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM app.v_removal_forecast;
\echo '== irregular wear'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM app.v_irregular_wear_ranking WHERE NOT is_spare;
\echo '== spares'
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM app.v_spare_tyre_age;

ROLLBACK;

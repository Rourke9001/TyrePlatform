CREATE OR REPLACE FUNCTION app.evaluate_exceptions()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_raised integer;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030', MESSAGE = 'no fleet is bound, so there is nothing to evaluate';
  END IF;
  -- The daily job takes lock class 371 and then 243. This pass takes 243 alone, so
  -- nothing takes them the other way round.
  PERFORM pg_advisory_xact_lock(243, hashtext(v_tenant::text));

  -- Each UPDATE repeats the open states, so a record a manager closed while this waited
  -- is checked again and skipped. MATERIALIZED runs the view once, not once for each
  -- record.
  WITH live AS MATERIALIZED (
    SELECT er.id AS rule_id, x.subject_type, x.subject_id
      FROM app.v_exception x
      JOIN app.exception_rule er ON er.tenant_id = x.tenant_id AND er.code = x.rule_code
     WHERE x.tenant_id = v_tenant AND NOT x.resolved_by_fitment),
  decided AS (
    SELECT e.id, e.tyre_id, e.vehicle_id, e.position_code, lt.inspection_id AS latest_id,
           CASE
             WHEN e.tyre_id IS NOT NULL
                  AND NOT app.tyre_holds_position(v_tenant, e.tyre_id, e.vehicle_id, e.position_code)
               THEN 'TYRE_LEFT'
             WHEN l.rule_id IS NOT NULL THEN NULL
             WHEN NOT er.enabled THEN 'RULE_DISABLED'
             WHEN seen.state = 'VOIDED' THEN 'INSPECTION_VOIDED'
             WHEN lt.inspection_id IS NOT NULL AND app.inspection_clears_exception(e, lt.inspection_id)
               THEN 'CLEARED'
           END::app.exception_closure AS because
      FROM app.exception e
      JOIN app.exception_rule er ON er.tenant_id = v_tenant AND er.id = e.rule_id
      JOIN app.inspection seen ON seen.tenant_id = v_tenant AND seen.id = e.inspection_id
      LEFT JOIN live l ON l.rule_id = e.rule_id AND l.subject_type = e.subject_type AND l.subject_id = e.subject_id
      LEFT JOIN app.v_latest_unit_inspection lt ON lt.tenant_id = v_tenant AND lt.vehicle_id = e.vehicle_id
     WHERE e.tenant_id = v_tenant AND e.state IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED'))
  UPDATE app.exception e
     SET state = 'CLOSED',
         closed_because = d.because,
         -- A fitment closed outside the movement functions has no departure event, so
         -- the close cites NULL.
         resolving_event_id = CASE WHEN d.because = 'TYRE_LEFT' THEN (
           SELECT x.event_id FROM app.tyre_departures(v_tenant, d.tyre_id, d.vehicle_id, d.position_code) x
            ORDER BY x.recorded_at DESC, x.occurred_at DESC, x.event_id DESC LIMIT 1) END,
         resolving_inspection_id = CASE WHEN d.because = 'CLEARED' THEN d.latest_id END
    FROM decided d
   WHERE e.id = d.id AND d.because IS NOT NULL
     AND e.tenant_id = v_tenant AND e.state IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED');
  WITH live AS MATERIALIZED (
    SELECT er.id AS rule_id, x.*
      FROM app.v_exception x
      JOIN app.exception_rule er ON er.tenant_id = x.tenant_id AND er.code = x.rule_code
     WHERE x.tenant_id = v_tenant AND NOT x.resolved_by_fitment)
  UPDATE app.exception e
     SET inspection_id = l.inspection_id, observed_at = l.observed_at,
         measure_mm = l.measure_mm, measure_pct = l.measure_pct,
         threshold_mm = l.threshold_mm, threshold_pct = l.threshold_pct, detail = l.detail
    FROM live l
   WHERE e.tenant_id = v_tenant AND e.state IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED')
     AND e.rule_id = l.rule_id AND e.subject_type = l.subject_type AND e.subject_id = l.subject_id
     AND CASE WHEN e.inspection_id = l.inspection_id
              THEN (e.observed_at, e.measure_mm, e.measure_pct, e.threshold_mm, e.threshold_pct, e.detail)
                   IS DISTINCT FROM
                   (l.observed_at, l.measure_mm, l.measure_pct, l.threshold_mm, l.threshold_pct, l.detail)
              ELSE app.exception_may_move_to(e, l.inspection_id) END;
  WITH live AS MATERIALIZED (
    SELECT er.id AS rule_id, x.*
      FROM app.v_exception x
      JOIN app.exception_rule er ON er.tenant_id = x.tenant_id AND er.code = x.rule_code
     WHERE x.tenant_id = v_tenant AND NOT x.resolved_by_fitment)
  INSERT INTO app.exception (tenant_id, rule_id, subject_type, subject_id, detail, severity, vehicle_id,
                             position_code, position_code_2, is_spare, axle_class, tyre_id,
                             raised_inspection_id, inspection_id, observed_at, measure_mm, measure_pct,
                             threshold_mm, threshold_pct)
  SELECT DISTINCT ON (l.rule_id, l.subject_type, l.subject_id)
         v_tenant, l.rule_id, l.subject_type, l.subject_id, l.detail, l.severity, l.vehicle_id,
         l.position_code, l.position_code_2, l.is_spare, l.axle_class, l.tyre_id,
         l.inspection_id, l.inspection_id, l.observed_at, l.measure_mm, l.measure_pct,
         l.threshold_mm, l.threshold_pct
    FROM live l
   WHERE NOT EXISTS (SELECT 1 FROM app.exception e
                      WHERE e.tenant_id = v_tenant AND e.rule_id = l.rule_id
                        AND e.subject_type = l.subject_type AND e.subject_id = l.subject_id
                        AND (e.state IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED')
                             OR (e.closed_because IN ('BY_HAND', 'TYRE_LEFT')
                                 AND e.inspection_id = l.inspection_id)))
     AND NOT (l.tyre_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM app.tyre_event te
                           WHERE te.tenant_id = v_tenant AND te.tyre_id = l.tyre_id
                             AND te.type IN ('REMOVED', 'ROTATED') AND te.recorded_at > l.observed_at))
   ORDER BY l.rule_id, l.subject_type, l.subject_id, l.observed_at DESC;
  GET DIAGNOSTICS v_raised = ROW_COUNT;
  RETURN v_raised;
END $function$;

REVOKE ALL ON FUNCTION app.evaluate_exceptions FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.evaluate_exceptions TO app_rw;

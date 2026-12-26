CREATE OR REPLACE FUNCTION app.inspection_clears_exception(p_exception app.exception, p_inspection uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM app.v_latest_unit_inspection lt
                  WHERE lt.tenant_id = p_exception.tenant_id AND lt.vehicle_id = p_exception.vehicle_id
                    AND lt.inspection_id = p_inspection)
     AND app.inspection_follows(p_exception.tenant_id, p_inspection, p_exception.inspection_id)
     AND COALESCE((
       SELECT CASE er.cleared_by
                WHEN 'TREAD_READING' THEN
                  EXISTS (SELECT 1 FROM app.reading r
                            JOIN app.position p ON p.tenant_id = p_exception.tenant_id AND p.id = r.position_id
                           WHERE r.tenant_id = p_exception.tenant_id AND r.inspection_id = p_inspection
                             AND r.vehicle_id = p_exception.vehicle_id AND p.code = p_exception.position_code
                             AND r.tyre_id = p_exception.tyre_id AND r.governing_tread_mm IS NOT NULL)
                  AND (p_exception.position_code_2 IS NULL
                       OR EXISTS (SELECT 1 FROM app.reading r
                                    JOIN app.position p ON p.tenant_id = p_exception.tenant_id AND p.id = r.position_id
                                   WHERE r.tenant_id = p_exception.tenant_id AND r.inspection_id = p_inspection
                                     AND r.vehicle_id = p_exception.vehicle_id AND p.code = p_exception.position_code_2
                                     AND r.governing_tread_mm IS NOT NULL))
                WHEN 'PRESSURE_READING' THEN
                  EXISTS (SELECT 1 FROM app.reading r
                            JOIN app.position p ON p.tenant_id = p_exception.tenant_id AND p.id = r.position_id
                           WHERE r.tenant_id = p_exception.tenant_id AND r.inspection_id = p_inspection
                             AND r.vehicle_id = p_exception.vehicle_id AND p.code = p_exception.position_code
                             AND r.tyre_id = p_exception.tyre_id AND r.pressure_kpa IS NOT NULL)
                WHEN 'ANY_INSPECTION' THEN true
                ELSE false
              END
         FROM app.exception_rule er
        WHERE er.tenant_id = p_exception.tenant_id AND er.id = p_exception.rule_id), false)
$function$;

REVOKE ALL ON FUNCTION app.inspection_clears_exception FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.inspection_clears_exception TO app_rw;

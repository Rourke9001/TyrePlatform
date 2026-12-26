CREATE OR REPLACE FUNCTION app.exception_may_move_to(p_exception app.exception, p_inspection uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM app.v_latest_unit_inspection lt
                  WHERE lt.tenant_id = p_exception.tenant_id AND lt.vehicle_id = p_exception.vehicle_id
                    AND lt.inspection_id = p_inspection)
     AND (app.inspection_follows(p_exception.tenant_id, p_inspection, p_exception.inspection_id)
          OR EXISTS (SELECT 1 FROM app.inspection i
                      WHERE i.tenant_id = p_exception.tenant_id AND i.id = p_exception.inspection_id
                        AND i.state = 'VOIDED'))
$function$;

REVOKE ALL ON FUNCTION app.exception_may_move_to FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.exception_may_move_to TO app_rw;

CREATE OR REPLACE FUNCTION app.tyre_holds_position(p_tenant uuid, p_tyre uuid, p_vehicle uuid, p_position_code text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM app.fitment ft
                   JOIN app.position p ON p.tenant_id = p_tenant AND p.id = ft.position_id
                  WHERE ft.tenant_id = p_tenant AND ft.tyre_id = p_tyre AND ft.vehicle_id = p_vehicle
                    AND ft.removed_at IS NULL AND p.code = p_position_code)
$function$;

REVOKE ALL ON FUNCTION app.tyre_holds_position FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tyre_holds_position TO app_rw;

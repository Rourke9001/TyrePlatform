CREATE OR REPLACE FUNCTION app.exception_assignees(p_exception uuid)
 RETURNS TABLE(user_id uuid, display_name text, role app.user_role)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT u.id, u.display_name, u.role
    FROM app.exception e
    JOIN app.app_user u ON u.tenant_id = e.tenant_id AND u.active
   WHERE e.id = p_exception
     AND (u.role IN ('CONTROLLER', 'ORG_ADMIN')
          OR (u.role = 'DEPOT_MANAGER'
              AND EXISTS (SELECT 1 FROM app.vehicle v
                            JOIN app.user_depot ud ON ud.tenant_id = e.tenant_id AND ud.depot_id = v.home_depot_id
                           WHERE v.tenant_id = e.tenant_id AND v.id = e.vehicle_id AND ud.user_id = u.id)))
$function$;

REVOKE ALL ON FUNCTION app.exception_assignees FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.exception_assignees TO app_rw;

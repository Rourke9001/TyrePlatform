CREATE OR REPLACE FUNCTION app.inspection_read_unit(p_tenant uuid, p_inspection uuid, p_vehicle uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM app.inspection i
                  WHERE i.tenant_id = p_tenant AND i.id = p_inspection AND i.vehicle_id = p_vehicle)
      OR EXISTS (SELECT 1 FROM app.reading r
                  WHERE r.tenant_id = p_tenant AND r.vehicle_id = p_vehicle AND r.inspection_id = p_inspection)
$function$;

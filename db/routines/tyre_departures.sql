CREATE OR REPLACE FUNCTION app.tyre_departures(p_tenant uuid, p_tyre uuid, p_vehicle uuid, p_position_code text)
 RETURNS TABLE(event_id uuid, recorded_at timestamp with time zone, occurred_at timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT e.id, e.recorded_at, e.occurred_at
    FROM app.tyre_event e
    JOIN app.fitment f ON f.tenant_id = p_tenant AND f.id = (e.payload->>'fitment_id')::uuid
    JOIN app.position p ON p.tenant_id = p_tenant AND p.id = f.position_id
   WHERE e.tenant_id = p_tenant AND e.tyre_id = p_tyre AND e.type = 'REMOVED'
     AND f.tyre_id = p_tyre AND f.vehicle_id = p_vehicle AND p.code = p_position_code
  UNION ALL
  SELECT e.id, e.recorded_at, e.occurred_at
    FROM app.tyre_event e
    LEFT JOIN app.fitment f ON f.tenant_id = p_tenant AND f.id = (e.payload->>'fitment_id')::uuid
   WHERE e.tenant_id = p_tenant AND e.tyre_id = p_tyre AND e.type = 'ROTATED'
     AND e.payload->>'from_position_code' = p_position_code
     AND COALESCE((e.payload->>'from_vehicle_id')::uuid, f.vehicle_id) = p_vehicle
$function$;

REVOKE ALL ON FUNCTION app.tyre_departures FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tyre_departures TO app_rw;

CREATE OR REPLACE FUNCTION app.last_movement(p_tyres uuid[], p_vehicles uuid[], p_positions uuid[], p_exact boolean DEFAULT false)
 RETURNS TABLE(at timestamp with time zone, words text)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_at     timestamptz;
  v_code   text;
  v_fleet  text;
BEGIN
  SELECT m.stamp, m.code, m.fleet INTO v_at, v_code, v_fleet
    FROM (SELECT e.occurred_at AS stamp, NULL::text AS code, NULL::text AS fleet
            FROM app.tyre_event e
           WHERE e.tenant_id = v_tenant AND e.tyre_id = ANY (p_tyres)
             AND e.to_state IS NOT NULL
          UNION ALL
          SELECT f.fitted_at, NULL, NULL
            FROM app.fitment f
           WHERE f.tenant_id = v_tenant AND f.tyre_id = ANY (p_tyres)
             AND f.removed_at IS NULL
          UNION ALL
          SELECT f.removed_at, NULL, NULL
            FROM app.fitment f
           WHERE f.tenant_id = v_tenant AND f.tyre_id = ANY (p_tyres)
             AND f.fitted_at < f.removed_at
          UNION ALL
          SELECT f.removed_at, p.code, v.fleet_number
            FROM unnest(p_vehicles, p_positions) AS pair(vehicle_id, position_id)
            JOIN app.fitment  f ON f.vehicle_id = pair.vehicle_id
                               AND f.position_id = pair.position_id
            JOIN app.position p ON p.id = f.position_id
            JOIN app.vehicle  v ON v.id = f.vehicle_id
           WHERE f.tenant_id = v_tenant AND p.tenant_id = v_tenant
             AND v.tenant_id = v_tenant
             AND f.fitted_at < f.removed_at) m
   ORDER BY m.stamp DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  at := v_at;
  words := CASE WHEN v_code IS NULL
                THEN format('this tyre''s last recorded movement is %s; this one cannot predate it',
                            app.tenant_ts_text(v_at, p_exact))
                ELSE format('position %s on %s was vacated at %s; this one cannot predate it',
                            v_code, v_fleet, app.tenant_ts_text(v_at, p_exact)) END;
  RETURN NEXT;
END $function$;

REVOKE ALL ON FUNCTION app.last_movement FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.last_movement TO app_rw;

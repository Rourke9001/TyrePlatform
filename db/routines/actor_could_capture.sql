CREATE OR REPLACE FUNCTION app.actor_could_capture(p_payload jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_actor  uuid := app.current_actor_id();
  w        tstzrange;
BEGIN
  IF EXISTS (SELECT 1 FROM app.inspection i
              WHERE i.tenant_id = v_tenant
                AND i.client_uuid = (p_payload ->> 'client_uuid')::uuid
                AND i.user_id = v_actor) THEN
    RETURN true;
  END IF;
  w := app.capture_window(p_payload);
  IF EXISTS (
    SELECT 1
      FROM (SELECT (p_payload ->> 'vehicle_id')::uuid AS vehicle_id
            UNION
            SELECT (e ->> 'vehicle_id')::uuid
              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload -> 'readings') = 'array'
                                             THEN p_payload -> 'readings' ELSE '[]'::jsonb END) e
            UNION
            SELECT (e ->> 'vehicle_id')::uuid
              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload -> 'absent_spares') = 'array'
                                             THEN p_payload -> 'absent_spares' ELSE '[]'::jsonb END) e) u
     WHERE u.vehicle_id IS NOT NULL
       AND NOT app.user_could_capture(v_actor, u.vehicle_id, lower(w), upper(w))) THEN
    RETURN false;
  END IF;
  -- A phone keeps its capture screen for a long time, so a capture may name a rig that
  -- a later trip has re-formed. It is not refused for that here.
  IF (p_payload ->> 'combination_id') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM app.combination c
                      WHERE c.tenant_id = v_tenant
                        AND c.id = (p_payload ->> 'combination_id')::uuid
                        AND c.motive_vehicle_id = (p_payload ->> 'vehicle_id')::uuid) THEN
    RETURN false;
  END IF;
  RETURN true;
END $function$;

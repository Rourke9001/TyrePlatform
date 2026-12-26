CREATE OR REPLACE FUNCTION app.submit_cites_task(p_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_actor  uuid := app.current_actor_id();
  v_unit   uuid;
  v_fleet  text;
  w        tstzrange;
BEGIN
  IF EXISTS (SELECT 1 FROM app.inspection i
              WHERE i.tenant_id = v_tenant
                AND i.client_uuid = (p_payload ->> 'client_uuid')::uuid
                AND i.user_id = v_actor) THEN
    RETURN;
  END IF;

  IF (p_payload ->> 'task_id') IS NULL THEN
    RAISE EXCEPTION 'this inspection names no inspection task' USING ERRCODE = 'TY029';
  END IF;
  SELECT k.vehicle_id INTO v_unit FROM app.inspection_task k
   WHERE k.tenant_id = v_tenant AND k.id = (p_payload ->> 'task_id')::uuid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this inspection names a task that is not in this fleet' USING ERRCODE = 'TY029';
  END IF;
  w := app.capture_window(p_payload);
  IF NOT EXISTS (
       SELECT 1
         FROM (SELECT (p_payload ->> 'vehicle_id')::uuid AS vehicle_id
               UNION ALL
               SELECT e::uuid
                 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p_payload -> 'observed_member_vehicle_ids') = 'array'
                                                     THEN p_payload -> 'observed_member_vehicle_ids' ELSE '[]'::jsonb END) e
               UNION ALL
               SELECT (e ->> 'vehicle_id')::uuid
                 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload -> 'readings') = 'array'
                                                THEN p_payload -> 'readings' ELSE '[]'::jsonb END) e
               UNION ALL
               SELECT (e ->> 'vehicle_id')::uuid
                 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload -> 'absent_spares') = 'array'
                                                THEN p_payload -> 'absent_spares' ELSE '[]'::jsonb END) e) u
        WHERE u.vehicle_id = v_unit)
     OR NOT app.user_could_capture(v_actor, v_unit, lower(w), upper(w)) THEN
    SELECT v.fleet_number INTO v_fleet FROM app.vehicle v
     WHERE v.tenant_id = v_tenant AND v.id = v_unit;
    RAISE EXCEPTION 'this inspection names a task on %, which it does not cover', v_fleet
      USING ERRCODE = 'TY029';
  END IF;
END $function$;

REVOKE ALL ON FUNCTION app.submit_cites_task FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_cites_task TO app_rw;

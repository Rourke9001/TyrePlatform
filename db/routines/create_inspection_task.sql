CREATE OR REPLACE FUNCTION app.create_inspection_task(p_vehicle uuid, p_due_on date DEFAULT NULL::date, p_nominee uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  veh      app.vehicle;
  tz       text;
  today    date;
  due_on   date;
  due_at   timestamptz;
  task     uuid;
BEGIN
  SELECT * INTO veh FROM app.vehicle v WHERE v.tenant_id = v_tenant AND v.id = p_vehicle;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
  END IF;
  IF veh.status IN ('DISPOSED', 'INACTIVE') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018',
      MESSAGE = format('%s is %s; a retired unit is not inspected', veh.fleet_number, lower(veh.status::text));
  END IF;

  SELECT t.timezone INTO tz FROM app.tenant t WHERE t.id = v_tenant;
  today  := app.tenant_today(tz);
  due_on := COALESCE(p_due_on, today);
  IF due_on < today THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018',
      MESSAGE = 'a task is due today or later, never in the past';
  END IF;
  due_at := ((due_on + 1)::timestamp AT TIME ZONE tz) - interval '1 microsecond';

  INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, requested_by, state, created_by)
  VALUES (v_tenant, p_vehicle, due_at, app.current_actor_id(), 'OPEN', app.current_actor_id())
  RETURNING id INTO task;
  IF p_nominee IS NOT NULL THEN
    PERFORM app.nominate_for_task(task, p_nominee);
  END IF;
  RETURN task;
END $function$;

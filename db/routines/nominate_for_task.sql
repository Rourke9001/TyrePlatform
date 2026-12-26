CREATE OR REPLACE FUNCTION app.nominate_for_task(p_task uuid, p_user uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  k        app.inspection_task;
  usr      app.app_user;
  unit     text;
  holder   text;
  nom      uuid;
BEGIN
  SELECT * INTO k FROM app.inspection_task t
   WHERE t.tenant_id = v_tenant AND t.id = p_task
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such inspection task in this fleet';
  END IF;
  IF k.state <> 'OPEN' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018',
      MESSAGE = format('this inspection is %s; only an open one takes a driver', lower(k.state::text));
  END IF;
  IF EXISTS (SELECT 1 FROM app.inspection_task_nomination n
              WHERE n.tenant_id = v_tenant AND n.task_id = p_task AND n.nominated_at > now()) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018',
      MESSAGE = 'this inspection was given another driver while this request was being made; refresh and try again';
  END IF;
  SELECT * INTO usr FROM app.app_user u WHERE u.tenant_id = v_tenant AND u.id = p_user;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such user in this fleet';
  END IF;
  IF NOT usr.active THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018', MESSAGE = format('%s is no longer active', usr.display_name);
  END IF;
  SELECT v.fleet_number, u.display_name INTO unit, holder
    FROM app.v_unit_coverage c
    JOIN app.vehicle v ON v.tenant_id = c.tenant_id AND v.id = c.vehicle_id
    JOIN app.app_user u ON u.tenant_id = c.tenant_id AND u.id = c.user_id
   WHERE c.tenant_id = v_tenant AND c.vehicle_id = k.vehicle_id AND c.span @> now();
  IF FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018',
      MESSAGE = format('%s is on %s''s trip; the inspection already goes to them', unit, holder);
  END IF;
  INSERT INTO app.inspection_task_nomination (tenant_id, task_id, user_id)
  VALUES (v_tenant, p_task, p_user)
  RETURNING id INTO nom;
  RETURN nom;
END $function$;

ALTER FUNCTION app.nominate_for_task OWNER TO app_writer;
REVOKE ALL ON FUNCTION app.nominate_for_task FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.nominate_for_task TO app_rw;

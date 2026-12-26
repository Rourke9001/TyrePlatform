CREATE OR REPLACE FUNCTION app.end_trip(p_trip uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  tr       app.trip;
BEGIN
  SELECT * INTO tr FROM app.trip t WHERE t.tenant_id = v_tenant AND t.id = p_trip FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such trip in this fleet';
  END IF;
  IF tr.ended_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = 'this trip has already ended; refresh to see who is on the truck now';
  END IF;
  IF tr.started_at > now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = 'this trip started after this request began; refresh and try again';
  END IF;
  UPDATE app.trip t SET ended_at = now(), ended_by = app.current_actor_id()
   WHERE t.tenant_id = v_tenant AND t.id = p_trip;
END $function$;

ALTER FUNCTION app.end_trip OWNER TO app_writer;
REVOKE ALL ON FUNCTION app.end_trip FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.end_trip TO app_rw;

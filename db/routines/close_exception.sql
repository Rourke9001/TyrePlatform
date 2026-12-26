CREATE OR REPLACE FUNCTION app.close_exception(p_exception uuid, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_state  app.exception_state;
BEGIN
  SELECT e.state INTO v_state FROM app.exception e
   WHERE e.tenant_id = v_tenant AND e.id = p_exception FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such exception in this fleet';
  END IF;
  IF NOT app.exception_move_allowed(v_state, 'CLOSED') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030', MESSAGE = 'this exception is closed already';
  END IF;
  UPDATE app.exception
     SET state = 'CLOSED', closed_because = 'BY_HAND', resolution_note = btrim(p_note, E' \t\r\n')
   WHERE tenant_id = v_tenant AND id = p_exception;
END $function$;

REVOKE ALL ON FUNCTION app.close_exception FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.close_exception TO app_rw;

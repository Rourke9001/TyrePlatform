CREATE OR REPLACE FUNCTION app.mark_exception_actioned(p_exception uuid, p_note text)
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
  IF NOT app.exception_move_allowed(v_state, 'ACTIONED') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = format('this exception is %s; only a raised or acknowledged exception is marked actioned',
                       lower(v_state::text));
  END IF;
  UPDATE app.exception
     SET state = 'ACTIONED',
         action_note = CASE WHEN p_note ~ '\S' THEN btrim(p_note, E' \t\r\n') END
   WHERE tenant_id = v_tenant AND id = p_exception;
END $function$;

REVOKE ALL ON FUNCTION app.mark_exception_actioned FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mark_exception_actioned TO app_rw;

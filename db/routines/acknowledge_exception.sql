CREATE OR REPLACE FUNCTION app.acknowledge_exception(p_exception uuid)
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
  IF NOT app.exception_move_allowed(v_state, 'ACKNOWLEDGED') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = format('this exception is %s; only a raised exception is acknowledged', lower(v_state::text));
  END IF;
  UPDATE app.exception SET state = 'ACKNOWLEDGED' WHERE tenant_id = v_tenant AND id = p_exception;
END $function$;

REVOKE ALL ON FUNCTION app.acknowledge_exception FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.acknowledge_exception TO app_rw;

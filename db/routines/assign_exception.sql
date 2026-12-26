CREATE OR REPLACE FUNCTION app.assign_exception(p_exception uuid, p_user uuid)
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
  IF v_state IN ('CLOSED', 'SUPPRESSED') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = 'this exception is closed; a closed exception is not assigned';
  END IF;
  UPDATE app.exception SET assignee_id = p_user WHERE tenant_id = v_tenant AND id = p_exception;
END $function$;

REVOKE ALL ON FUNCTION app.assign_exception FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assign_exception TO app_rw;

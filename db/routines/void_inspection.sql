CREATE OR REPLACE FUNCTION app.void_inspection(p_inspection uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE v_state app.inspection_state;
BEGIN
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY019',
      MESSAGE = 'a void carries a reason',
      HINT    = 'say why the capture is wrong (FR-INS-012)';
  END IF;
  SELECT i.state INTO v_state FROM app.inspection i WHERE i.id = p_inspection;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY012',
      MESSAGE = 'no such inspection in this fleet';
  END IF;
  IF v_state = 'VOIDED' THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY019',
      MESSAGE = 'this inspection is already voided',
      HINT    = 'a void is final; capture the unit again (FR-INS-012)';
  END IF;
  UPDATE app.inspection
     SET state = 'VOIDED', void_reason = btrim(p_reason)
   WHERE id = p_inspection;
END $function$;

REVOKE ALL ON FUNCTION app.void_inspection FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.void_inspection TO app_rw;

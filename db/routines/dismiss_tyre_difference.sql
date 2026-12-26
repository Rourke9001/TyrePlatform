CREATE OR REPLACE FUNCTION app.dismiss_tyre_difference(p_warning uuid, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  w_code   text;
  w_source app.warning_source;
  i_state  app.inspection_state;
  r_unit   uuid;
  r_code   text;
  r_tyre   uuid;
  v_cn     text;
BEGIN
  IF p_note IS NULL OR btrim(p_note) = '' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'a dismissal carries a reason',
      HINT    = 'say why the driver''s report does not stand';
  END IF;
  SELECT w.warning_code, w.source, i.state, r.vehicle_id, p.code, r.tyre_id
    INTO w_code, w_source, i_state, r_unit, r_code, r_tyre
    FROM app.inspection_warning w
    JOIN app.inspection i ON i.id = w.inspection_id
    LEFT JOIN app.reading r ON r.id = w.reading_id
    LEFT JOIN app.position p ON p.id = r.position_id
   WHERE w.id = p_warning;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such report in this fleet';
  END IF;
  IF w_code IS DISTINCT FROM 'FR-INS-027' OR w_source IS DISTINCT FROM 'SERVER'
     OR r_code IS NULL OR r_tyre IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022', MESSAGE = 'this warning is not a tyre report';
  END IF;
  IF i_state = 'VOIDED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the inspection was voided; nothing to dismiss';
  END IF;

  IF EXISTS (SELECT 1 FROM app.v_tyre_difference v WHERE v.warning_id = p_warning) THEN
    BEGIN
      INSERT INTO app.tyre_difference_dismissal (tenant_id, warning_id, note)
      VALUES (app.current_tenant_id(), p_warning, btrim(p_note));
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_cn = CONSTRAINT_NAME;
      IF v_cn IS DISTINCT FROM 'tyre_difference_dismissal_once' THEN
        RAISE;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'TY022',
        MESSAGE = 'this report has left the list: it was dismissed, or the tyre has moved';
    END;
  ELSIF EXISTS (SELECT 1 FROM app.v_tyre_difference v
                 WHERE v.vehicle_id = r_unit AND v.position_code = r_code AND v.tyre_id = r_tyre) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'a later report of this tyre at this position is listed; dismiss that one';
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'this report has left the list: it was dismissed, or the tyre has moved';
  END IF;
END $function$;

REVOKE ALL ON FUNCTION app.dismiss_tyre_difference FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.dismiss_tyre_difference TO app_rw;

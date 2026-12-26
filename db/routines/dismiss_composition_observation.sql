CREATE OR REPLACE FUNCTION app.dismiss_composition_observation(p_warning uuid, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  w_code   text;
  w_source app.warning_source;
  i_state  app.inspection_state;
  rig      app.combination;
  resolved app.composition_observation;
BEGIN
  IF p_note IS NULL OR btrim(p_note) = '' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'a dismissal carries a reason',
      HINT    = 'say why the driver''s report is not being applied';
  END IF;
  SELECT w.warning_code, w.source, i.state INTO w_code, w_source, i_state
    FROM app.inspection_warning w
    JOIN app.inspection i ON i.id = w.inspection_id
   WHERE w.id = p_warning;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such observation in this fleet';
  END IF;
  IF w_code IS DISTINCT FROM 'FR-INS-063' OR w_source IS DISTINCT FROM 'SERVER' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'this warning is not a composition report';
  END IF;
  IF i_state = 'VOIDED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the inspection was voided; nothing to apply',
      HINT    = 'a voided capture is not evidence of a coupling (FR-INS-012)';
  END IF;

  SELECT c.* INTO rig
    FROM app.combination c
    JOIN app.inspection i ON i.combination_id = c.id
   WHERE i.id = (SELECT w.inspection_id FROM app.inspection_warning w WHERE w.id = p_warning)
     FOR UPDATE OF c;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the report names no rig; set the rig by hand';
  END IF;

  SELECT o.* INTO resolved FROM app.composition_observation o
   WHERE o.warning_id = p_warning;
  IF FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = format('this report was already %s on %s',
                       lower(resolved.action::text), app.tenant_ts_text(resolved.created_at));
  END IF;

  INSERT INTO app.composition_observation
    (tenant_id, warning_id, combination_id, action, note)
  VALUES (app.current_tenant_id(), p_warning, rig.id, 'DISMISSED', btrim(p_note));
END $function$;

REVOKE ALL ON FUNCTION app.dismiss_composition_observation FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.dismiss_composition_observation TO app_rw;

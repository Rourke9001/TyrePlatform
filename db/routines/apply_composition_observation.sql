CREATE OR REPLACE FUNCTION app.apply_composition_observation(p_warning uuid, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  w_code      text;
  w_source    app.warning_source;
  w_value     text;
  i_state     app.inspection_state;
  i_started   timestamptz;
  i_received  timestamptz;
  observed_at timestamptz;
  rig         app.combination;
  resolved    app.composition_observation;
  observed    uuid[];
  outside     text;
  motive_fn   text;
  towed       jsonb;
  new_rig     uuid;
BEGIN
  SELECT w.warning_code, w.source, w.entered_value, i.state, i.started_at, i.received_at
    INTO w_code, w_source, w_value, i_state, i_started, i_received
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

  -- Locked before the resolved check, so two controllers who act on one report take
  -- turns here.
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
  IF rig.effective_to IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = format('stale: the rig ended on %s', app.tenant_ts_text(rig.effective_to)),
      HINT    = 'dismiss the report; the coupling it describes is history';
  END IF;
  IF w_value IS NULL OR jsonb_typeof(w_value::jsonb) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the report carries no observed set; set the rig by hand';
  END IF;
  SELECT array_agg(e::uuid) INTO observed
    FROM jsonb_array_elements_text(w_value::jsonb) e;
  IF observed IS NULL OR cardinality(observed) = 0
     OR array_position(observed, NULL) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the report carries no observed set; set the rig by hand';
  END IF;
  SELECT COALESCE(v.fleet_number, o.id::text) INTO outside
    FROM unnest(observed) o(id)
    LEFT JOIN app.vehicle v ON v.id = o.id
   WHERE NOT EXISTS (SELECT 1 FROM app.combination_member cm
                      WHERE cm.combination_id = rig.id AND cm.vehicle_id = o.id)
   LIMIT 1;
  IF outside IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = format('the report names %s, which is not in the offered rig; set the rig by hand', outside);
  END IF;
  IF NOT (rig.motive_vehicle_id = ANY(observed)) THEN
    SELECT v.fleet_number INTO motive_fn FROM app.vehicle v WHERE v.id = rig.motive_vehicle_id;
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = format('the report does not name %s, the rig''s motive unit; set the rig by hand', motive_fn);
  END IF;

  -- A phone's clock is not trusted, so its instant is held between the rig's own start
  -- and the time the server received the inspection.
  observed_at := greatest(rig.effective_from, least(i_started, i_received));

  PERFORM app.end_combination_at(rig.id, observed_at);
  SELECT jsonb_agg(jsonb_build_object('vehicle_id', cm.vehicle_id, 'descriptor', cm.descriptor)
                   ORDER BY cm.sequence)
    INTO towed
    FROM app.combination_member cm
   WHERE cm.combination_id = rig.id
     AND cm.vehicle_id = ANY(observed)
     AND cm.vehicle_id <> rig.motive_vehicle_id;
  IF towed IS NOT NULL THEN
    new_rig := app.create_combination_at(rig.motive_vehicle_id, towed, observed_at);
  END IF;

  INSERT INTO app.composition_observation
    (tenant_id, warning_id, combination_id, action, resulting_combination_id, note)
  VALUES (app.current_tenant_id(), p_warning, rig.id, 'APPLIED', new_rig, NULLIF(btrim(p_note), ''));
  RETURN new_rig;
END $function$;

REVOKE ALL ON FUNCTION app.apply_composition_observation FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_composition_observation TO app_rw;

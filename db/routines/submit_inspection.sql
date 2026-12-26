CREATE OR REPLACE FUNCTION app.submit_inspection(p_payload jsonb)
 RETURNS TABLE(inspection_id uuid, created boolean)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant     uuid := app.current_tenant_id();
  v_actor      uuid := app.current_actor_id();
  v_cu         uuid := (p_payload ->> 'client_uuid')::uuid;
  v_vehicle    uuid := (p_payload ->> 'vehicle_id')::uuid;
  v_task       uuid := (p_payload ->> 'task_id')::uuid;
  v_combination uuid := (p_payload ->> 'combination_id')::uuid;
  v_insp       uuid;
  v_found      uuid;
  v_reading    uuid;
  v_hours      int;
  v_skew       int;
  v_want       int;
  v_side       app.side;
  v_spare      boolean;
  v_fitted     uuid;
  v_odo        bigint;
  v_ord        int;
  v_n          int;
  v_gran       numeric;
  v_rg         numeric;
  v_press      int;
  v_constraint text;
  v_tz         text;
  a            jsonb;
  r            jsonb;
  w            jsonb;
  t            jsonb;
BEGIN
  IF v_tenant IS NULL OR v_actor IS NULL THEN
    RAISE EXCEPTION 'submit_inspection called with no tenant or actor bound'
      USING ERRCODE = 'TY010';
  END IF;
  IF v_cu IS NULL THEN
    RAISE EXCEPTION 'the payload carries no client_uuid' USING ERRCODE = 'TY005';
  END IF;
  IF (p_payload ->> 'submitted_at') IS NULL THEN
    RAISE EXCEPTION 'the payload carries no submitted_at' USING ERRCODE = 'TY005';
  END IF;
  v_skew := COALESCE(
    (app.config_for(v_tenant, 'submitted_at_future_skew_minutes', now()) #>> '{}')::int, 5);
  IF (p_payload ->> 'submitted_at')::timestamptz > now() + make_interval(mins => v_skew) THEN
    RAISE EXCEPTION 'submitted_at % is more than % minutes ahead of the server clock; check the device time and resubmit',
      p_payload ->> 'submitted_at', v_skew USING ERRCODE = 'TY021';
  END IF;
  IF jsonb_typeof(p_payload -> 'readings') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'the payload carries no readings array' USING ERRCODE = 'TY005';
  END IF;
  IF jsonb_array_length(p_payload -> 'readings') = 0 THEN
    RAISE EXCEPTION 'the payload carries an empty readings array' USING ERRCODE = 'TY005';
  END IF;
  SELECT i.id INTO v_found FROM app.inspection i
   WHERE i.tenant_id = v_tenant AND i.client_uuid = v_cu;
  IF FOUND THEN
    inspection_id := v_found; created := false; RETURN NEXT; RETURN;
  END IF;
  PERFORM app.capture_window(p_payload);
  v_hours := COALESCE(
    (app.config_for(v_tenant, 'duplicate_inspection_min_hours', now()) #>> '{}')::int, 4);
  -- Both times come from the phone, because a capture can wait there for days. Captures
  -- can also arrive out of order, so the window looks both ways.
  IF EXISTS (
    SELECT 1 FROM app.reading rd
      JOIN app.inspection i ON i.id = rd.inspection_id
     WHERE rd.tenant_id = v_tenant
       AND i.state <> 'VOIDED'
       AND i.submitted_at > (p_payload ->> 'submitted_at')::timestamptz - make_interval(hours => v_hours)
       AND i.submitted_at < (p_payload ->> 'submitted_at')::timestamptz + make_interval(hours => v_hours)
       AND rd.vehicle_id IN (
             SELECT DISTINCT (e ->> 'vehicle_id')::uuid
               FROM jsonb_array_elements(p_payload -> 'readings') e))
  THEN
    RAISE EXCEPTION 'a unit in this submit was already inspected within % hours', v_hours
      USING ERRCODE = 'TY003';
  END IF;
  PERFORM 1 FROM app.vehicle WHERE id = v_vehicle;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'vehicle not visible' USING ERRCODE = 'TY007';
  END IF;

  -- Two sends of one capture can both pass the lookup above. The later one fails on the
  -- unique key, and READ COMMITTED then lets it read the stored row.
  BEGIN
    INSERT INTO app.inspection (
      tenant_id, vehicle_id, combination_id, user_id, client_uuid,
      started_at, submitted_at, odometer, duration_seconds,
      comment, defect_report, device_id, app_version, completeness_pct, state)
    VALUES (
      v_tenant, v_vehicle, v_combination, v_actor, v_cu,
      (p_payload ->> 'started_at')::timestamptz, (p_payload ->> 'submitted_at')::timestamptz,
      (p_payload ->> 'odometer_km')::bigint, (p_payload ->> 'duration_seconds')::int,
      p_payload ->> 'comment', p_payload ->> 'defect_report',
      p_payload ->> 'device_id', p_payload ->> 'app_version',
      COALESCE((p_payload ->> 'completeness_pct')::numeric, 100), 'SYNCED')
    RETURNING id INTO v_insp;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint IS DISTINCT FROM 'inspection_tenant_id_client_uuid_key' THEN
      RAISE;
    END IF;
    SELECT i.id INTO v_found FROM app.inspection i
     WHERE i.tenant_id = v_tenant AND i.client_uuid = v_cu;
    IF NOT FOUND THEN
      RAISE;
    END IF;
    inspection_id := v_found; created := false; RETURN NEXT; RETURN;
  END;
  IF v_combination IS NOT NULL AND jsonb_array_length(
       COALESCE(p_payload -> 'observed_member_vehicle_ids', '[]'::jsonb)) > 0 THEN
    -- Narrowed before the join, or the members of every other rig would read as
    -- unmatched.
    IF EXISTS (
      SELECT 1
        FROM (SELECT jsonb_array_elements_text(p_payload -> 'observed_member_vehicle_ids')::uuid AS id) obs
        FULL JOIN (SELECT vehicle_id FROM app.combination_member
                    WHERE combination_id = v_combination) cm
               ON cm.vehicle_id = obs.id
       WHERE obs.id IS NULL OR cm.vehicle_id IS NULL)
    THEN
      INSERT INTO app.inspection_warning (
        tenant_id, inspection_id, warning_code, entered_value, response, source)
      VALUES (v_tenant, v_insp, 'FR-INS-063',
              (p_payload ->> 'observed_member_vehicle_ids'), NULL, 'SERVER');
    END IF;
  END IF;
  v_want := (app.config_for(v_tenant, 'tread_reading_count', now()) #>> '{}')::int;
  v_gran := (app.config_for(v_tenant, 'tread_capture_granularity_mm', now()) #>> '{}')::numeric;

  -- The map from entry order to position covers one or three readings. Two would store
  -- the far edge as the centre.
  IF v_want IS NULL OR v_want NOT IN (1, 3) THEN
    RAISE EXCEPTION 'the tenant configures tread_reading_count = %, which is neither 1 nor 3',
      COALESCE(v_want::text, 'nothing') USING ERRCODE = 'TY005';
  END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(p_payload -> 'readings') LOOP
    IF r ? 'governing_tread_mm' THEN
      RAISE EXCEPTION 'governing_tread_mm is derived and must not be submitted'
        USING ERRCODE = 'TY006';
    END IF;

    -- A capture can wait on the phone for days, so a position from any version of the
    -- unit's configuration is accepted.
    SELECT p.side, p.is_spare INTO v_side, v_spare
      FROM app.position p
      JOIN app.axle_configuration ac ON ac.id = p.configuration_id
     WHERE p.id = (r ->> 'position_id')::uuid
       AND p.tenant_id = v_tenant
       AND (ac.tenant_id, ac.code) = (
             SELECT a2.tenant_id, a2.code
               FROM app.vehicle v JOIN app.axle_configuration a2 ON a2.id = v.configuration_id
              WHERE v.id = (r ->> 'vehicle_id')::uuid AND v.tenant_id = v_tenant);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'position % is not on any version of vehicle %''s configuration',
        r ->> 'position_id', r ->> 'vehicle_id' USING ERRCODE = 'TY004';
    END IF;

    -- The jsonb_array_length of a missing key is NULL and not an error, so the type is
    -- checked first.
    IF jsonb_typeof(r -> 'treads') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'position % is missing its tread readings', r ->> 'position_id'
        USING ERRCODE = 'TY005';
    END IF;

    SELECT jsonb_array_length(r -> 'treads') INTO v_n;
    IF v_n <> v_want THEN
      RAISE EXCEPTION 'position % carried % tread readings, the tenant configures %',
        r ->> 'position_id', v_n, v_want USING ERRCODE = 'TY005';
    END IF;
    IF v_n < 1 THEN
      RAISE EXCEPTION 'position % carried no tread readings', r ->> 'position_id'
        USING ERRCODE = 'TY005';
    END IF;
    v_press := (r ->> 'pressure_kpa')::int;
    IF v_press IS NOT NULL AND (v_press < 0 OR v_press > 1200) THEN
      RAISE EXCEPTION 'position %''s pressure of % kPa is outside the accepted range',
        r ->> 'position_id', v_press USING ERRCODE = 'TY005';
    END IF;
    v_rg := COALESCE((r ->> 'granularity_mm')::numeric, v_gran);
    IF v_rg IS NULL OR v_rg NOT IN (1.0, 0.5, 0.1) THEN
      RAISE EXCEPTION 'position % claims a gauge granularity of %, which is not 1.0, 0.5 or 0.1',
        r ->> 'position_id', COALESCE(v_rg::text, 'nothing') USING ERRCODE = 'TY005';
    END IF;

    INSERT INTO app.reading (
      tenant_id, inspection_id, vehicle_id, position_id, tyre_id,
      pressure_kpa, pressure_temperature, damage_flag, damage_type,
      wear_pattern, note, source, capture_seconds)
    VALUES (
      v_tenant, v_insp, (r ->> 'vehicle_id')::uuid, (r ->> 'position_id')::uuid,
      (r ->> 'tyre_id')::uuid, (r ->> 'pressure_kpa')::int,
      COALESCE((r ->> 'pressure_temperature')::app.temperature_state, 'UNKNOWN'),
      COALESCE((r ->> 'damage_flag')::boolean, false),
      r ->> 'damage_type', r ->> 'wear_pattern', r ->> 'note', 'MANUAL',
      (r ->> 'seconds')::int)
    RETURNING id INTO v_reading;
    IF (r ->> 'tyre_id') IS NOT NULL THEN
      SELECT f.tyre_id INTO v_fitted FROM app.fitment f
       WHERE f.tenant_id = v_tenant
         AND f.vehicle_id = (r ->> 'vehicle_id')::uuid
         AND f.position_id = (r ->> 'position_id')::uuid
         AND f.removed_at IS NULL
       LIMIT 1;
      IF FOUND AND v_fitted IS DISTINCT FROM (r ->> 'tyre_id')::uuid THEN
        INSERT INTO app.inspection_warning (
          tenant_id, inspection_id, reading_id, warning_code, entered_value, response, source)
        VALUES (v_tenant, v_insp, v_reading, 'FR-OFF-016', (r ->> 'tyre_id'), NULL, 'SERVER');
      END IF;
    END IF;
    IF (r -> 'tyre_differs') = 'true'::jsonb AND (r ->> 'tyre_id') IS NOT NULL THEN
      INSERT INTO app.inspection_warning (
        tenant_id, inspection_id, reading_id, warning_code, entered_value, response, source)
      VALUES (v_tenant, v_insp, v_reading, 'FR-INS-027', (r ->> 'tyre_id'), NULL, 'SERVER');
    END IF;
    -- The driver enters left to right as seen from above. OUTER is away from the centre
    -- line, so the order reverses between sides.
    v_ord := 0;
    FOR t IN SELECT * FROM jsonb_array_elements(r -> 'treads') LOOP
      v_ord := v_ord + 1;
      IF jsonb_typeof(t) <> 'number' THEN
        RAISE EXCEPTION 'position %, tread reading %, is not a number',
          r ->> 'position_id', v_ord USING ERRCODE = 'TY005';
      END IF;
      IF (t #>> '{}')::numeric < 0 OR (t #>> '{}')::numeric > app.max_tread_mm() THEN
        RAISE EXCEPTION 'position %, tread reading % of % mm, is outside the accepted range of 0 to % mm',
          r ->> 'position_id', v_ord, (t #>> '{}')::numeric, trunc(app.max_tread_mm()) USING ERRCODE = 'TY005';
      END IF;
      INSERT INTO app.reading_measurement (
        tenant_id, reading_id, ordinal, tread_mm, position, orientation_known, granularity_mm)
      VALUES (
        v_tenant, v_reading, v_ord, (t #>> '{}')::numeric,
        CASE
          WHEN v_n = 1 THEN 'CENTRE'::app.tread_position
          WHEN v_side = 'RIGHT' THEN (ARRAY['INNER','CENTRE','OUTER']::app.tread_position[])[v_ord]
          ELSE (ARRAY['OUTER','CENTRE','INNER']::app.tread_position[])[v_ord]
        END,
        NOT v_spare,
        v_rg);
    END LOOP;

    FOR w IN SELECT * FROM jsonb_array_elements(COALESCE(r -> 'warnings', '[]'::jsonb)) LOOP
      INSERT INTO app.inspection_warning (
        tenant_id, inspection_id, reading_id, warning_code, entered_value, response, source)
      VALUES (v_tenant, v_insp, v_reading, w ->> 'code', w ->> 'entered_value',
              w ->> 'response', 'CLIENT');
    END LOOP;
  END LOOP;
  FOR a IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload -> 'absent_spares', '[]'::jsonb)) LOOP
    SELECT p.is_spare INTO v_spare
      FROM app.position p
      JOIN app.axle_configuration ac ON ac.id = p.configuration_id
     WHERE p.id = (a ->> 'position_id')::uuid
       AND p.tenant_id = v_tenant
       AND (ac.tenant_id, ac.code) = (
             SELECT a2.tenant_id, a2.code
               FROM app.vehicle v JOIN app.axle_configuration a2 ON a2.id = v.configuration_id
              WHERE v.id = (a ->> 'vehicle_id')::uuid AND v.tenant_id = v_tenant);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'position % is not on any version of vehicle %''s configuration',
        a ->> 'position_id', a ->> 'vehicle_id' USING ERRCODE = 'TY004';
    END IF;
    IF NOT v_spare THEN
      RAISE EXCEPTION 'position % is not a spare; only a spare can be reported absent',
        a ->> 'position_id' USING ERRCODE = 'TY005';
    END IF;
    IF EXISTS (SELECT 1 FROM app.reading r
                WHERE r.inspection_id = v_insp
                  AND r.vehicle_id = (a ->> 'vehicle_id')::uuid
                  AND r.position_id = (a ->> 'position_id')::uuid) THEN
      RAISE EXCEPTION 'position % carries a reading and cannot also be absent',
        a ->> 'position_id' USING ERRCODE = 'TY005';
    END IF;
    INSERT INTO app.inspection_absent_spare (tenant_id, inspection_id, vehicle_id, position_id)
    VALUES (v_tenant, v_insp, (a ->> 'vehicle_id')::uuid, (a ->> 'position_id')::uuid);
  END LOOP;

  -- This constraint waits for COMMIT, where the API could only answer 500. Checked
  -- here, it gives the phone a refusal.
  SET CONSTRAINTS ALL IMMEDIATE;

  FOR w IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload -> 'warnings', '[]'::jsonb)) LOOP
    INSERT INTO app.inspection_warning (
      tenant_id, inspection_id, warning_code, entered_value, response, source)
    VALUES (v_tenant, v_insp, w ->> 'code', w ->> 'entered_value', w ->> 'response', 'CLIENT');
  END LOOP;
  v_odo := (p_payload ->> 'odometer_km')::bigint;
  IF v_odo IS NOT NULL THEN
    BEGIN
      INSERT INTO app.vehicle_odometer_reading (
        tenant_id, vehicle_id, reading_date, odometer_km, source, inspection_id)
      VALUES (
        v_tenant, v_vehicle,
        ((p_payload ->> 'submitted_at')::timestamptz AT TIME ZONE 'UTC')::date,
        v_odo, 'INSPECTION', v_insp);
    EXCEPTION
      -- Only the odometer's own codes, so any other error still fails the submit.
      WHEN SQLSTATE 'TY001' OR SQLSTATE 'TY002' OR unique_violation THEN
        INSERT INTO app.inspection_warning (
          tenant_id, inspection_id, warning_code, entered_value, response, source)
        VALUES (v_tenant, v_insp, 'DR-020', v_odo::text, NULL, 'SERVER');
    END;
  END IF;
  IF v_task IS NOT NULL THEN
    UPDATE app.inspection_task k
       SET state = 'COMPLETED', completed_inspection_id = v_insp
     WHERE k.tenant_id = v_tenant AND k.id = v_task AND k.state = 'OPEN'
       AND app.inspection_read_unit(v_tenant, v_insp, k.vehicle_id);
  END IF;
  SELECT t.timezone INTO v_tz FROM app.tenant t WHERE t.id = v_tenant;
  UPDATE app.inspection_task k
     SET state = 'COMPLETED', completed_inspection_id = v_insp
   WHERE k.tenant_id = v_tenant AND k.state = 'OPEN'
     AND k.vehicle_id IN (SELECT r.vehicle_id FROM app.reading r
                           WHERE r.tenant_id = v_tenant AND r.inspection_id = v_insp)
     AND k.created_at <= (p_payload ->> 'submitted_at')::timestamptz
     AND (k.due_at AT TIME ZONE v_tz)::date
         <= ((p_payload ->> 'submitted_at')::timestamptz AT TIME ZONE v_tz)::date;

  inspection_id := v_insp; created := true; RETURN NEXT;
END $function$;

REVOKE ALL ON FUNCTION app.submit_inspection FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_inspection TO app_rw;

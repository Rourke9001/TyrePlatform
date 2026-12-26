CREATE OR REPLACE FUNCTION app.rotate_tyres(p_vehicle uuid, p_moves jsonb, p_odometers jsonb DEFAULT NULL::jsonb, p_occurred_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_backdate_reason text DEFAULT NULL::text, p_occurred_on date DEFAULT NULL::date)
 RETURNS TABLE(tyre_id uuid, fitment_id uuid)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  stamp      timestamptz;
  to_vids    uuid[];
  to_pids    uuid[];
  from_vids  uuid[];
  from_pids  uuid[];
  veh        app.vehicle;
  dest       app.vehicle;
  m          jsonb;
  mv         record;
  un         record;
  kv         record;
  befores    jsonb;
  moved      uuid[];
  rig_units  uuid[];
  allowed    uuid[];
  named      uuid[];
  touched    uuid[];
  to_vehicle uuid;
  to_cfg     uuid;
  src_unit   uuid;
  odo        bigint;
  n_moves    int;
  n_uniq     int;
  n_closed   int;
  new_fit    uuid;
  to_code    text;
  to_fleet   text;
  bad        text;
  fit_at     timestamptz;
BEGIN
  SELECT * INTO veh FROM app.vehicle v WHERE v.id = p_vehicle FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
  END IF;
  IF veh.status = 'DISPOSED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'this unit is disposed; nothing is fitted to it';
  END IF;
  IF p_occurred_at IS NOT NULL AND p_occurred_on IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a movement names a day or an instant, not both';
  END IF;
  IF p_moves IS NULL OR jsonb_typeof(p_moves) <> 'array' OR jsonb_array_length(p_moves) < 2 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a rotation is two or more moves',
      HINT    = 'one tyre changing position is a remove and a fit (FR-FIT-010)';
  END IF;

  SELECT array_agg((e.value->>'tyre_id')::uuid) INTO moved
    FROM jsonb_array_elements(p_moves) e;

  -- Tyres are locked in id order, so two rotations that share one take turns and cannot
  -- deadlock.
  PERFORM 1 FROM app.tyre t WHERE t.id = ANY (moved) ORDER BY t.id FOR UPDATE;
  to_vids := ARRAY(SELECT COALESCE((e.value->>'to_vehicle_id')::uuid, p_vehicle)
                     FROM jsonb_array_elements(p_moves) WITH ORDINALITY e(value, n) ORDER BY e.n);
  to_pids := ARRAY(SELECT (e.value->>'to_position_id')::uuid
                     FROM jsonb_array_elements(p_moves) WITH ORDINALITY e(value, n) ORDER BY e.n);
  SELECT array_agg(f.vehicle_id ORDER BY f.id), array_agg(f.position_id ORDER BY f.id)
    INTO from_vids, from_pids
    FROM app.fitment f
   WHERE f.tyre_id = ANY (moved) AND f.removed_at IS NULL;
  PERFORM app.lock_position_pairs(to_vids || from_vids, to_pids || from_pids);
  IF p_occurred_on IS NULL THEN
    stamp := COALESCE(p_occurred_at, now());
  ELSE
    PERFORM app.backdate_reason_ok(p_occurred_on, p_backdate_reason);
    stamp := app.place_movement(p_occurred_on, moved, to_vids, to_pids);
  END IF;
  PERFORM 1
     FROM app.combination c
     JOIN app.combination_member cm ON cm.combination_id = c.id
    WHERE cm.vehicle_id = p_vehicle
      AND c.effective_from <= stamp
      AND (c.effective_to IS NULL OR stamp < c.effective_to)
      FOR SHARE OF c;

  SELECT COALESCE(array_agg(DISTINCT cm2.vehicle_id), ARRAY[]::uuid[])
    INTO rig_units
    FROM app.combination c
    JOIN app.combination_member cm  ON cm.combination_id = c.id
                                   AND cm.vehicle_id = p_vehicle
    JOIN app.combination_member cm2 ON cm2.combination_id = c.id
   WHERE c.effective_from <= stamp
     AND (c.effective_to IS NULL OR stamp < c.effective_to);
  allowed := ARRAY(SELECT DISTINCT u FROM unnest(rig_units || p_vehicle) u);
  named   := ARRAY(SELECT DISTINCT COALESCE((e.value->>'to_vehicle_id')::uuid, p_vehicle)
                     FROM jsonb_array_elements(p_moves) e);

  -- Units are locked in id order for the same reason.
  PERFORM 1 FROM app.vehicle v
   WHERE v.id = ANY (named) AND v.id = ANY (allowed)
   ORDER BY v.id FOR SHARE;
  SELECT v.fleet_number INTO bad FROM app.vehicle v
   WHERE v.id = ANY (named) AND v.id = ANY (allowed) AND v.status = 'DISPOSED'
   ORDER BY v.id LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('%s is disposed; nothing is fitted to it', bad);
  END IF;
  FOR m IN SELECT e.value FROM jsonb_array_elements(p_moves) e LOOP
    to_vehicle := COALESCE((m->>'to_vehicle_id')::uuid, p_vehicle);
    SELECT * INTO dest FROM app.vehicle v WHERE v.id = to_vehicle FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
    END IF;
    IF to_vehicle <> ALL (allowed) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('%s is not in this unit''s rig at that time', dest.fleet_number),
        HINT    = 'a rotation moves casings within one rig (FR-VEH-031, BR-FIT-005)';
    END IF;
    SELECT f.vehicle_id INTO src_unit FROM app.fitment f
     WHERE f.tyre_id = (m->>'tyre_id')::uuid AND f.removed_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012',
        MESSAGE = format('tyre %s is not on this unit or its rig', m->>'tyre_id');
    END IF;
    IF src_unit <> ALL (allowed) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('tyre %s is on %s, which is not in this unit''s rig at that time',
                         m->>'tyre_id',
                         (SELECT v.fleet_number FROM app.vehicle v WHERE v.id = src_unit));
    END IF;
  END LOOP;

  FOR m IN SELECT e.value FROM jsonb_array_elements(p_moves) e LOOP
    to_vehicle := COALESCE((m->>'to_vehicle_id')::uuid, p_vehicle);
    SELECT v.configuration_id INTO to_cfg FROM app.vehicle v WHERE v.id = to_vehicle;
    IF NOT EXISTS (SELECT 1 FROM app.position p
                    WHERE p.id = (m->>'to_position_id')::uuid
                      AND p.configuration_id = to_cfg) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'no such position on this unit';
    END IF;
    IF (m->>'tread_mm')::numeric IS NULL
       OR (m->>'tread_mm')::numeric <= 0
       OR (m->>'tread_mm')::numeric > app.max_tread_mm() THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('every move records its tread in millimetres, above 0 and at most %s',
                         app.max_tread_mm());
    END IF;
    IF EXISTS (SELECT 1 FROM app.fitment f
                WHERE f.vehicle_id = to_vehicle AND f.removed_at IS NULL
                  AND f.position_id = (m->>'to_position_id')::uuid
                  AND NOT (f.tyre_id = ANY (moved))) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('position %s carries a tyre this rotation does not move',
                         (SELECT p.code FROM app.position p WHERE p.id = (m->>'to_position_id')::uuid));
    END IF;
    SELECT f.fitted_at INTO fit_at FROM app.fitment f
     WHERE f.tyre_id = (m->>'tyre_id')::uuid AND f.removed_at IS NULL;
    IF stamp < fit_at THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012',
        MESSAGE = format('tyre %s was fitted at %s; a rotation cannot predate its own fitment',
                         m->>'tyre_id', app.tenant_ts_text(fit_at, true));
    END IF;
    IF p_occurred_on IS NULL THEN
      PERFORM app.fitment_instant_ok((m->>'tyre_id')::uuid, stamp, p_backdate_reason);
    END IF;
  END LOOP;
  SELECT count(DISTINCT (COALESCE((e.value->>'to_vehicle_id')::uuid, p_vehicle),
                         (e.value->>'to_position_id')::uuid)),
         count(*)
    INTO n_uniq, n_moves
    FROM jsonb_array_elements(p_moves) e;
  IF n_uniq <> n_moves THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'two moves cannot target the same position';
  END IF;
  IF array_length(ARRAY(SELECT DISTINCT unnest(moved)), 1) <> n_moves THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'a tyre appears twice in this rotation';
  END IF;
  PERFORM app.positions_free_at(stamp, to_vids, to_pids);
  IF p_odometers IS NOT NULL THEN
    IF jsonb_typeof(p_odometers) <> 'object' THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'odometer readings are given per unit, as an object of unit id to reading';
    END IF;
    touched := ARRAY(SELECT DISTINCT s.u FROM (
                       SELECT COALESCE((e.value->>'to_vehicle_id')::uuid, p_vehicle) AS u
                         FROM jsonb_array_elements(p_moves) e
                       UNION ALL
                       SELECT f.vehicle_id
                         FROM app.fitment f
                        WHERE f.removed_at IS NULL AND f.tyre_id = ANY (moved)
                          AND f.vehicle_id = ANY (allowed)) s);
    FOR kv IN SELECT j.key AS k, j.value AS v FROM jsonb_each(p_odometers) j LOOP
      IF kv.k <> ALL (SELECT u::text FROM unnest(touched) u) THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = format('%s is not a unit this rotation touches', kv.k);
      END IF;
      IF jsonb_typeof(kv.v) <> 'number' OR (kv.v #>> '{}') !~ '^[0-9]+$' THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = format('%s reads %s; an odometer is a whole number of kilometres',
                           kv.k, kv.v #>> '{}');
      END IF;
    END LOOP;
  END IF;
  FOR un IN SELECT DISTINCT f.vehicle_id AS vid
              FROM app.fitment f
             WHERE f.removed_at IS NULL AND f.tyre_id = ANY (moved)
               AND f.vehicle_id = ANY (allowed)
             ORDER BY f.vehicle_id LOOP
    odo := (p_odometers ->> un.vid::text)::bigint;
    IF odo IS NOT NULL AND EXISTS (
         SELECT 1 FROM app.fitment f
          WHERE f.vehicle_id = un.vid AND f.removed_at IS NULL
            AND f.tyre_id = ANY (moved)
            AND f.fitted_odometer IS NOT NULL AND f.fitted_odometer > odo) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('%s reads %s, below the odometer of a fitment being rotated out',
                         (SELECT v.fleet_number FROM app.vehicle v WHERE v.id = un.vid), odo);
    END IF;
  END LOOP;
  SELECT jsonb_object_agg(f.tyre_id::text,
                          jsonb_build_object('code', p.code,
                                             'orientation', f.mount_orientation::text,
                                             'vehicle_id', f.vehicle_id,
                                             'fleet_number', v.fleet_number))
    INTO befores
    FROM app.fitment f
    JOIN app.position p ON p.id = f.position_id
    JOIN app.vehicle v  ON v.id = f.vehicle_id
   WHERE f.removed_at IS NULL AND f.tyre_id = ANY (moved) AND f.vehicle_id = ANY (allowed);

  -- Every fitment closes before any opens, because a unique index is checked for each
  -- row and a swap fills one position twice.
  UPDATE app.fitment f
     SET removed_at       = stamp,
         removed_odometer = (p_odometers ->> f.vehicle_id::text)::bigint,
         removed_tread_mm = (SELECT (e.value->>'tread_mm')::numeric
                               FROM jsonb_array_elements(p_moves) e
                              WHERE (e.value->>'tyre_id')::uuid = f.tyre_id),
         removal_reason   = 'rotation',
         distance_km      = CASE WHEN (p_odometers ->> f.vehicle_id::text) IS NOT NULL
                                  AND f.fitted_odometer IS NOT NULL
                                 THEN (p_odometers ->> f.vehicle_id::text)::bigint
                                      - f.fitted_odometer END,
         distance_source  = CASE WHEN (p_odometers ->> f.vehicle_id::text) IS NOT NULL
                                  AND f.fitted_odometer IS NOT NULL
                                 THEN 'MEASURED'::app.distance_provenance
                                 ELSE 'UNAVAILABLE'::app.distance_provenance END
   WHERE f.removed_at IS NULL AND f.tyre_id = ANY (moved)
     AND f.vehicle_id = ANY (allowed);

  -- READ COMMITTED checks the row again, so a fitment closed meanwhile is not matched,
  -- and the count shows it.
  GET DIAGNOSTICS n_closed = ROW_COUNT;
  IF n_closed <> n_moves THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'a fitment in this rotation was changed by another action; reload the unit and try again';
  END IF;

  FOR mv IN SELECT (e.value->>'tyre_id')::uuid                            AS tid,
                   (e.value->>'to_position_id')::uuid                     AS pid,
                   (e.value->>'tread_mm')::numeric                        AS tread,
                   COALESCE((e.value->>'to_vehicle_id')::uuid, p_vehicle) AS vid
              FROM jsonb_array_elements(p_moves) e LOOP
    INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at,
                             fitted_odometer, fitted_tread_mm, mount_orientation)
    VALUES (app.current_tenant_id(), mv.tid, mv.vid, mv.pid, stamp,
            (p_odometers ->> mv.vid::text)::bigint, mv.tread,
            (befores->(mv.tid::text)->>'orientation')::app.mount_orientation)
    RETURNING id INTO new_fit;

    UPDATE app.tyre t
       SET last_tread_mm = CASE WHEN t.last_tread_at IS NULL OR t.last_tread_at < stamp
                                THEN mv.tread ELSE t.last_tread_mm END,
           last_tread_at = CASE WHEN t.last_tread_at IS NULL OR t.last_tread_at < stamp
                                THEN stamp ELSE t.last_tread_at END
     WHERE t.id = mv.tid;

    SELECT p.code INTO to_code FROM app.position p WHERE p.id = mv.pid;
    SELECT v.fleet_number INTO to_fleet FROM app.vehicle v WHERE v.id = mv.vid;
    INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                                from_state, to_state, reason, payload)
    VALUES (app.current_tenant_id(), mv.tid, 'ROTATED', stamp,
            'FITTED', 'FITTED', 'rotation',
            jsonb_build_object('from_position_code', befores->(mv.tid::text)->>'code',
                               'to_position_code', to_code,
                               'from_vehicle_id', befores->(mv.tid::text)->>'vehicle_id',
                               'to_vehicle_id', mv.vid,
                               'from_fleet_number', befores->(mv.tid::text)->>'fleet_number',
                               'to_fleet_number', to_fleet,
                               'fitment_id', new_fit,
                               'backdate_reason',
                               NULLIF(btrim(COALESCE(p_backdate_reason, '')), '')));

    tyre_id    := mv.tid;
    fitment_id := new_fit;
    RETURN NEXT;
  END LOOP;
END $function$;

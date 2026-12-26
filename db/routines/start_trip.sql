CREATE OR REPLACE FUNCTION app.start_trip(p_motive uuid, p_driver uuid, p_add_trailers uuid[] DEFAULT '{}'::uuid[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant     uuid := app.current_tenant_id();
  adds         uuid[] := COALESCE(p_add_trailers, '{}'::uuid[]);
  usr          app.app_user;
  veh          app.vehicle;
  prior_motive uuid;
  rig          uuid;
  trailer      uuid;
  unit         text;
  kind         app.unit_kind;
  holder       uuid;
  holder_fleet text;
  blocked      text;
  towed        jsonb;
  trip         uuid;
BEGIN
  -- FOR NO KEY UPDATE does not block an insert that only points at this row.
  SELECT * INTO usr FROM app.app_user u
   WHERE u.tenant_id = v_tenant AND u.id = p_driver
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such user in this fleet';
  END IF;
  IF NOT usr.active THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028', MESSAGE = format('%s is no longer active', usr.display_name);
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(adds) a WHERE a IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028', MESSAGE = 'every added trailer names a unit';
  END IF;

  SELECT t.vehicle_id INTO prior_motive FROM app.trip t
   WHERE t.tenant_id = v_tenant AND t.user_id = p_driver AND t.ended_at IS NULL;
  -- Units are locked in id order, as create_combination_at locks them.
  PERFORM 1 FROM app.vehicle v
   WHERE v.tenant_id = v_tenant
     AND v.id IN (SELECT p_motive
                  UNION ALL
                  SELECT cm.vehicle_id
                    FROM app.combination c
                    JOIN app.combination_member cm ON cm.tenant_id = c.tenant_id AND cm.combination_id = c.id
                   WHERE c.tenant_id = v_tenant AND c.motive_vehicle_id = p_motive AND c.effective_to IS NULL
                  UNION ALL
                  SELECT a FROM unnest(adds) a
                  UNION ALL
                  SELECT prior_motive)
   ORDER BY v.id
     FOR UPDATE;

  SELECT * INTO veh FROM app.vehicle v WHERE v.tenant_id = v_tenant AND v.id = p_motive;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
  END IF;
  IF veh.unit_kind = 'TRAILER' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = format('a trip is driven on a horse, rigid or light vehicle; %s is a trailer', veh.fleet_number);
  END IF;
  IF veh.status IN ('DISPOSED', 'INACTIVE') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = format('%s is %s; a retired unit does not go on a trip', veh.fleet_number, lower(veh.status::text));
  END IF;
  SELECT c.id INTO rig FROM app.combination c
   WHERE c.tenant_id = v_tenant AND c.motive_vehicle_id = p_motive AND c.effective_to IS NULL;
  FOREACH trailer IN ARRAY adds LOOP
    SELECT v.fleet_number, v.unit_kind INTO unit, kind
      FROM app.vehicle v WHERE v.tenant_id = v_tenant AND v.id = trailer;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
    END IF;
    IF kind <> 'TRAILER' THEN
      RAISE EXCEPTION USING ERRCODE = 'TY028',
        MESSAGE = format('only a trailer is added to a trip; %s is a %s', unit, lower(kind::text));
    END IF;
    SELECT c.motive_vehicle_id, mv.fleet_number INTO holder, holder_fleet
      FROM app.combination_member cm
      JOIN app.combination c ON c.tenant_id = cm.tenant_id AND c.id = cm.combination_id
      JOIN app.vehicle mv ON mv.tenant_id = c.tenant_id AND mv.id = c.motive_vehicle_id
     WHERE cm.tenant_id = v_tenant AND cm.vehicle_id = trailer
       AND cm.vehicle_id <> c.motive_vehicle_id AND c.effective_to IS NULL;
    IF FOUND AND holder = p_motive THEN
      RAISE EXCEPTION USING ERRCODE = 'TY028',
        MESSAGE = format('%s is already coupled to %s', unit, holder_fleet);
    ELSIF FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY028',
        MESSAGE = format('%s is coupled to %s; free it before adding it to this trip', unit, holder_fleet);
    END IF;
  END LOOP;
  SELECT string_agg(format('%s due %s', b.fleet_number, to_char(b.due_on, 'YYYY-MM-DD')), ', '
                    ORDER BY b.walk_order) INTO blocked
    FROM (SELECT x.fleet_number, min(x.due_on) AS due_on, min(x.walk_order) AS walk_order
            FROM app.trip_start_blockers(p_motive, adds) x
           GROUP BY x.vehicle_id, x.fleet_number) b;
  IF blocked IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = 'a trip cannot start before its due inspections are done: ' || blocked;
  END IF;

  IF EXISTS (SELECT 1 FROM app.trip t
              WHERE t.tenant_id = v_tenant AND t.ended_at IS NULL
                AND (t.vehicle_id = p_motive OR t.user_id = p_driver) AND t.started_at > now()) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = 'this unit or driver went on another trip while this one was being started; refresh and try again';
  END IF;
  UPDATE app.trip t SET ended_at = now(), ended_by = app.current_actor_id()
   WHERE t.tenant_id = v_tenant AND t.ended_at IS NULL
     AND (t.vehicle_id = p_motive OR t.user_id = p_driver);
  IF cardinality(adds) > 0 THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('vehicle_id', cm.vehicle_id, 'descriptor', cm.descriptor)
                              ORDER BY cm.sequence), '[]'::jsonb)
      INTO towed
      FROM app.combination_member cm
     WHERE cm.tenant_id = v_tenant AND cm.combination_id = rig AND cm.vehicle_id <> p_motive;
    towed := towed || (SELECT jsonb_agg(jsonb_build_object('vehicle_id', a.id) ORDER BY a.ord)
                         FROM unnest(adds) WITH ORDINALITY a(id, ord));
    IF rig IS NOT NULL THEN
      PERFORM app.end_combination_at(rig, now());
    END IF;
    PERFORM app.create_combination_at(p_motive, towed, now());
  END IF;

  INSERT INTO app.trip (tenant_id, vehicle_id, user_id, started_at, started_by, combination_id)
  VALUES (v_tenant, p_motive, p_driver, now(), app.current_actor_id(),
          (SELECT c.id FROM app.combination c
            WHERE c.tenant_id = v_tenant AND c.motive_vehicle_id = p_motive AND c.effective_to IS NULL))
  RETURNING id INTO trip;
  RETURN trip;
END $function$;

ALTER FUNCTION app.start_trip OWNER TO app_writer;
REVOKE ALL ON FUNCTION app.start_trip FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.start_trip TO app_rw;

CREATE OR REPLACE FUNCTION app.transfer_tyre(p_tyre uuid, p_to_depot uuid, p_occurred_on date DEFAULT NULL::date, p_backdate_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  stamp timestamptz;
  ty    app.tyre;
  dep   app.depot;
  held  uuid;
BEGIN
  SELECT * INTO ty FROM app.tyre t WHERE t.id = p_tyre FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  IF ty.state <> 'IN_STOCK' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre is %s; only a tyre in stock is transferred', ty.state);
  END IF;
  SELECT * INTO dep FROM app.depot d WHERE d.id = p_to_depot;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'no such depot in this fleet';
  END IF;
  IF dep.type NOT IN ('DEPOT', 'STORE') OR NOT dep.active THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('%s is not an active depot or store', dep.name);
  END IF;
  SELECT d.id INTO held FROM app.depot d
   WHERE d.id = ty.current_depot_id AND d.type IN ('DEPOT', 'STORE');
  IF dep.id = held THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('this tyre is already at %s', dep.name);
  END IF;
  PERFORM app.backdate_reason_ok(p_occurred_on, p_backdate_reason);
  stamp := app.place_movement(p_occurred_on, ARRAY[p_tyre]);
  UPDATE app.tyre t SET current_depot_id = p_to_depot WHERE t.id = p_tyre;
  INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                              from_state, to_state, reason, payload)
  VALUES (app.current_tenant_id(), p_tyre, 'TRANSFERRED', stamp,
          'IN_STOCK', 'IN_STOCK', NULLIF(btrim(COALESCE(p_backdate_reason, '')), ''),
          jsonb_build_object('from_depot_id', held, 'depot_id', p_to_depot));
END $function$;

REVOKE ALL ON FUNCTION app.transfer_tyre FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.transfer_tyre TO app_rw;
